// Pretend services for the tests: a search API, a few web stores, and RDAP.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ferret-test-'));
export const NOW = Date.parse('2027-04-07T10:00:00Z');
export const KEY = 'BSA-test-key-0123456789';

/** Makes the test pictures with ffmpeg: the product photo, a mirrored resized copy, and an unrelated picture. */
export function pictures() {
  const d = tmpDir();
  const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  ff(['-f', 'lavfi', '-i', 'testsrc=size=480x480:rate=1', '-frames:v', '1', path.join(d, 'product.png')]);
  ff(['-i', path.join(d, 'product.png'), '-vf', 'hflip,scale=300:300,eq=saturation=1.4', '-q:v', '6', path.join(d, 'copy.jpg')]);
  ff(['-f', 'lavfi', '-i', 'mandelbrot=size=400x400:rate=1', '-frames:v', '1', path.join(d, 'other.jpg')]);
  return { product: fs.readFileSync(path.join(d, 'product.png')), copy: fs.readFileSync(path.join(d, 'copy.jpg')), other: fs.readFileSync(path.join(d, 'other.jpg')) };
}

const page = (title, body, extra = '') => `<!doctype html><html><head><title>${title}</title>${extra}</head><body>${body}</body></html>`;

/** One server plays the search API, the stores and RDAP. Hostnames are told apart by the Host header. */
export async function fakeWeb(pics) {
  const calls = [];
  let port;
  const sites = {
    'copycat-store.test': {
      '/products/serum': page('Glow Lab Vitamin C Serum | 70% OFF Today', `<h1>Vitamin C Serum</h1><img src="/img/serum.jpg"><p>A bright, weightless serum with 15% vitamin C that wakes up tired skin by morning.</p><button>Add to cart</button><p>$14.99</p>`, '<script src="https://cdn.shopify.com/s/theme.js"></script>'),
    },
    'wordy-shop.test': {
      '/serum': page('Brightening Serum', `<img src="/img/other.jpg"><p>A bright, weightless serum with 15% vitamin C that wakes up tired skin by morning.</p><p>Buy now $9</p>`),
    },
    'honest-blog.test': {
      '/review': page('My skincare shelf', `<p>I tried a serum from Glow Lab last spring and it was fine.</p><img src="/img/other.jpg">`),
    },
  };
  const server = http.createServer(async (req, res) => {
    // fetch() can't set the Host header, so fetchVia puts the hostname in the path instead.
    const via = /^\/__host\/([^/]+)(\/.*)$/.exec(req.url);
    const host = via ? via[1] : String(req.headers.host).split(':')[0];
    const url = new URL(via ? via[2] : req.url, `http://${host}`);
    calls.push({ host, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers });
    const json = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (host === 'search.test') {
      if (req.headers['x-subscription-token'] !== KEY) return json(401, { error: { detail: 'Invalid subscription token' } });
      const base = (h) => `http://${h}:${port}`;
      return json(200, { web: { results: [
        { url: `${base('copycat-store.test')}/products/serum`, title: 'Glow Lab Vitamin C Serum', description: '70% off' },
        { url: `${base('wordy-shop.test')}/serum`, title: 'Brightening Serum', description: '' },
        { url: `${base('honest-blog.test')}/review`, title: 'My skincare shelf', description: '' },
        { url: 'https://www.glowlab.com/products/serum', title: 'Glow Lab', description: 'ours' },
        { url: 'https://www.reddit.com/r/skincare/1', title: 'thread', description: '' },
        { url: 'javascript:alert(1)', title: 'bad', description: '' },
      ] } });
    }
    if (host === 'rdap.test') {
      if (url.pathname === '/domain/copycat-store.test') return json(200, { entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar Ltd']]], entities: [{ roles: ['abuse'], vcardArray: ['vcard', [['email', {}, 'text', 'abuse@registrar.example']]] }] }] });
      if (url.pathname === '/ip/127.0.0.1') return json(200, { name: 'EXAMPLE-HOSTING', entities: [{ roles: ['abuse'], vcardArray: ['vcard', [['email', {}, 'text', 'abuse@hosting.example']]] }] });
      return json(404, {});
    }
    if (url.pathname === '/img/serum.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(pics.copy); }
    if (url.pathname === '/img/other.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(pics.other); }
    const html = sites[host]?.[url.pathname];
    if (!html) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<title>Not found</title>'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  const hosts = Object.fromEntries(['search.test', 'rdap.test', ...Object.keys(sites)].map((h) => [h, '127.0.0.1']));
  return { calls, sites, port, hosts, base: (h) => `http://${h}:${port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** Fetch that sends *.test hosts to the pretend web. */
export const fetchVia = (web) => (url, opts) => {
  const u = new URL(url);
  if (u.hostname.endsWith('.test')) return fetch(`http://127.0.0.1:${web.port}/__host/${u.hostname}${u.pathname}${u.search}`, opts);
  return fetch(url, opts);
};

export async function start(web, env = {}, { dataDir = tmpDir(), clock = { t: NOW } } = {}) {
  const server = createServer({
    env: { FERRET_ALLOW_PRIVATE: '1', FERRET_SEARCH_BASE: web ? web.base('search.test') : '', FERRET_RDAP_BASE: web ? web.base('rdap.test') : '', ...env },
    dataDir, log: () => {}, now: () => clock.t, schedule: false,
    hosts: web?.hosts, fetch: web ? fetchVia(web) : fetch,
    resolve: async (d) => { if (d === 'copycat-store.test') return ['127.0.0.1']; const e = new Error('not found'); e.code = 'ENOTFOUND'; throw e; },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, headers = {}, raw } = {}) => {
    const r = await fetch(base + p, { method, headers: { ...(method !== 'GET' ? { 'X-Ferret': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  const waitForScan = async () => { for (let i = 0; i < 200 && server.isScanning(); i++) await new Promise((r) => setTimeout(r, 50)); };
  return { server, base, call, json, waitForScan, dataDir, clock, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
