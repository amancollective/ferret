import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pictures, fakeWeb, start, KEY } from './helpers.js';
import { makeFetcher, readHtml, isPrivate } from '../src/page.js';
import { hashPhoto, similarity, MATCH } from '../src/photos.js';
import { lookalikes, looksLike } from '../src/lookalikes.js';
import { queriesFor } from '../src/search.js';
import { scorePage } from '../src/scan.js';
import { draftNotice } from '../src/takedown.js';
import { staticFile } from '../server.mjs';

let pics;
let web;
before(async () => { pics = pictures(); web = await fakeWeb(pics); });
after(() => web.close());

async function setUp(t) {
  await t.json('/api/settings', { method: 'PUT', body: { search: { service: 'brave', key: KEY }, alertUrl: '' } });
  await t.json('/api/brand', { method: 'PUT', body: { name: 'Glow Lab', domains: 'https://www.glowlab.com/\nglowlab.co.uk', phrases: ['A bright, weightless serum with 15% vitamin C that wakes up tired skin by morning.'], contact: { name: 'Priya Shah', email: 'legal@glowlab.example' } } });
  const { product } = await t.json('/api/products', { method: 'POST', body: { name: 'Vitamin C Serum', url: 'https://www.glowlab.com/products/serum' } });
  const r = await t.call(`/api/products/${product.id}/photo`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, raw: pics.product });
  assert.equal(r.status, 200);
  return product;
}

test('photo hashes match resized, recoloured and mirrored copies, and not other pictures', async () => {
  const p = await hashPhoto(pics.product);
  const copy = await hashPhoto(pics.copy);
  const other = await hashPhoto(pics.other);
  assert.ok(similarity(copy.hash, p) >= MATCH, `copy similarity ${similarity(copy.hash, p)}`);
  assert.ok(similarity(other.hash, p) < MATCH, `other similarity ${similarity(other.hash, p)}`);
});

test('reading pages: private addresses are refused unless allowed', async () => {
  assert.equal(isPrivate('10.1.2.3'), true);
  assert.equal(isPrivate('169.254.169.254'), true);
  assert.equal(isPrivate('::1'), true);
  assert.equal(isPrivate('93.184.216.34'), false);
  const strict = makeFetcher({ hosts: web.hosts });
  await assert.rejects(strict(`http://127.0.0.1:${web.port}/`), /private/);
  await assert.rejects(strict(`${web.base('copycat-store.test')}/products/serum`), /private/);
  await assert.rejects(strict('file:///etc/passwd'), /web addresses/);
  const open = makeFetcher({ allowPrivate: true, hosts: web.hosts });
  const r = await open(`${web.base('copycat-store.test')}/products/serum`);
  assert.equal(r.status, 200);
  const page = readHtml(r.body.toString(), r.url);
  assert.equal(page.platform, 'Shopify');
  assert.equal(page.shop, true);
  assert.equal(page.price, '$14.99');
  assert.deepEqual(page.images, [`${web.base('copycat-store.test')}/img/serum.jpg`]);
});

test('look-alike domains, search queries, scoring and the notice draft', () => {
  const alike = lookalikes('glowlab.com');
  for (const d of ['glowlab-outlet.com', 'glowlab.shop', 'glowlb.com']) assert.ok(alike.includes(d), d);
  assert.ok(!alike.includes('glowlab.com'));
  assert.equal(looksLike('glow-lab.shop', ['glowlab.com']), true);
  assert.equal(looksLike('sunbeam.com', ['glowlab.com']), false);
  const brand = { name: 'Glow Lab', domains: ['glowlab.com'], phrases: ['A bright, weightless serum that wakes up skin'], excludes: [] };
  const products = [{ id: 'p1', name: 'Vitamin C Serum', phrase: '' }];
  const q = queriesFor(brand, products);
  assert.ok(q.every((x) => x.includes('-site:glowlab.com')));
  assert.ok(q.some((x) => x.startsWith('"Vitamin C Serum"')));
  const s = scorePage({ host: 'glowlab-outlet.com', page: { title: 'Glow Lab Vitamin C Serum', text: 'A bright, weightless serum that wakes up skin', shop: true, price: '$5' }, brand, products });
  assert.equal(s.score, 25 + 15 + 20 + 10 + 10);
  assert.equal(scorePage({ host: 'blog.example', page: { title: 'My shelf', text: 'I like Glow Lab', shop: false }, brand, products }).score, 5);
  const notice = draftNotice({ kind: 'copyright', brand, finding: { url: 'https://x.example/p', domain: 'x.example', photo: { similarity: 0.95 } }, product: { name: 'Vitamin C Serum', url: '' }, contact: {} });
  assert.match(notice, /\[Your full name\]/);
  assert.match(notice, /\[Your signature\]/);
  assert.match(notice, /https:\/\/x\.example\/p/);
});

test('a scan finds the copied store and the copied words, leaves out the rest, and keeps evidence', async () => {
  const t = await start(web);
  try {
    const product = await setUp(t);
    const r = await t.call('/api/scan', { method: 'POST' });
    assert.equal(r.status, 202);
    await t.waitForScan();
    const s = await t.json('/api/state');
    assert.equal(s.scans[0].errors.length, 0, s.scans[0].errors.join('; '));
    const domains = s.findings.map((f) => f.domain).sort();
    assert.deepEqual(domains, ['copycat-store.test', 'wordy-shop.test']);
    const copy = s.findings.find((f) => f.domain === 'copycat-store.test');
    assert.equal(copy.level, 'likely');
    assert.equal(copy.photo.productId, product.id);
    assert.equal(copy.platform, 'Shopify');
    assert.ok(copy.reasons.some((x) => /photo/.test(x)));
    assert.match(copy.advice, /Shopify/);
    assert.match(copy.evidence.sha256, /^[a-f0-9]{64}$/);
    const wordy = s.findings.find((f) => f.domain === 'wordy-shop.test');
    assert.equal(wordy.photo, null);
    assert.ok(wordy.reasons.some((x) => /Copies your words/.test(x)));
    // Never read our own site, reddit or a non-web address.
    assert.ok(!web.calls.some((c) => /glowlab|reddit/.test(c.host)));
    // Searches counted.
    assert.equal(s.settings.searchesLeft, 200 - s.scans[0].searches);
    assert.ok(web.calls.filter((c) => c.host === 'search.test').every((c) => /-site:glowlab\.com/.test(c.query.q)));
    // Evidence comes back as a plain-text download.
    const ev = await t.call(`/api/findings/${copy.id}/evidence`);
    assert.equal(ev.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(ev.headers.get('content-disposition'), /attachment/);
    assert.match(await ev.text(), /Vitamin C Serum/);
    // A second scan doesn't duplicate.
    await t.call('/api/scan', { method: 'POST' });
    await t.waitForScan();
    assert.equal((await t.json('/api/state')).findings.length, 2);
  } finally { await t.close(); }
});

test('the notice step looks up the registrar and host and drafts, but sends nothing', async () => {
  const t = await start(web);
  try {
    await setUp(t);
    await t.call('/api/scan', { method: 'POST' });
    await t.waitForScan();
    const { findings } = await t.json('/api/state');
    const copy = findings.find((f) => f.domain === 'copycat-store.test');
    const before = web.calls.length;
    const n = await t.json(`/api/findings/${copy.id}/notice`, { method: 'POST', body: { kind: 'copyright' } });
    assert.equal(n.contacts.registrar, 'Example Registrar Ltd');
    assert.equal(n.contacts.registrarAbuse, 'abuse@registrar.example');
    assert.equal(n.contacts.hostAbuse, 'abuse@hosting.example');
    assert.match(n.notice, /Priya Shah/);
    assert.match(n.notice, /legal@glowlab\.example/);
    assert.match(n.notice, /\[Your signature\]/);
    assert.match(n.notice, /photo on the page above matches/);
    assert.ok(web.calls.slice(before).every((c) => c.host === 'rdap.test'), 'only RDAP lookups, nothing sent anywhere');
    const tm = await t.json(`/api/findings/${copy.id}/notice`, { method: 'POST', body: { kind: 'trademark' } });
    assert.match(tm.notice, /Trademark infringement report/);
    const upd = await t.json(`/api/findings/${copy.id}`, { method: 'PUT', body: { status: 'notice-sent', notes: 'Sent to registrar' } });
    assert.equal(upd.finding.status, 'notice-sent');
    assert.ok(upd.finding.noticeSentAt);
    const bad = await t.call(`/api/findings/${copy.id}`, { method: 'PUT', body: { status: 'deleted' } });
    assert.equal(bad.status, 400);
    const csv = await (await t.call('/api/findings.csv')).text();
    assert.match(csv, /copycat-store\.test/);
    assert.match(csv, /notice-sent/);
  } finally { await t.close(); }
});

test('rechecking a page that has been taken down marks it gone', async () => {
  const t = await start(web);
  try {
    await setUp(t);
    await t.call('/api/scan', { method: 'POST' });
    await t.waitForScan();
    const { findings } = await t.json('/api/state');
    const wordy = findings.find((f) => f.domain === 'wordy-shop.test');
    const saved = web.sites['wordy-shop.test']['/serum'];
    delete web.sites['wordy-shop.test']['/serum'];
    try {
      const r = await t.json(`/api/findings/${wordy.id}/recheck`, { method: 'POST' });
      assert.equal(r.gone, true);
      assert.equal(r.finding.status, 'gone');
    } finally { web.sites['wordy-shop.test']['/serum'] = saved; }
  } finally { await t.close(); }
});

test('settings, checks and limits', async () => {
  const t = await start(web);
  try {
    let r = await t.call('/api/scan', { method: 'POST' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /key/);
    r = await t.call('/api/settings', { method: 'PUT', body: { alertUrl: 'http://not-https.example' } });
    assert.equal(r.status, 400);
    r = await t.call('/api/brand', { method: 'PUT', body: { domains: 'not a domain' } });
    assert.equal(r.status, 400);
    r = await t.call('/api/products', { method: 'POST', body: { name: '' } });
    assert.equal(r.status, 400);
    const { product } = await t.json('/api/products', { method: 'POST', body: { name: 'Serum' } });
    r = await t.call(`/api/products/${product.id}/photo`, { method: 'PUT', headers: { 'Content-Type': 'image/svg+xml' }, raw: '<svg/>' });
    assert.equal(r.status, 400);
    r = await t.call(`/api/products/${product.id}/photo`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, raw: 'not a picture' });
    assert.equal(r.status, 400);
    // The key is kept in config.json, readable by its owner only, and never sent back.
    await t.json('/api/settings', { method: 'PUT', body: { search: { service: 'brave', key: 'wrong-key' }, monthlySearches: 3 } });
    const cfg = path.join(t.dataDir, 'config.json');
    assert.equal(fs.statSync(cfg).mode & 0o777, 0o600);
    const s = await t.json('/api/state');
    assert.equal(s.settings.keySet, true);
    assert.ok(!JSON.stringify(s).includes('wrong-key'));
    // A wrong key stops the scan with a clear message.
    await t.json('/api/brand', { method: 'PUT', body: { name: 'Glow Lab', domains: 'glowlab.com' } });
    await t.call('/api/scan', { method: 'POST' });
    await t.waitForScan();
    const after1 = await t.json('/api/state');
    assert.match(after1.scans[0].errors[0], /turned down the key/);
    // Changes need the dashboard header.
    r = await fetch(`${t.base}/api/brand`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('with a password, the dashboard needs signing in; without one, only this computer', async () => {
  const t = await start(web, { FERRET_PASSWORD: 'correct horse battery' });
  try {
    let r = await t.call('/api/state');
    assert.equal(r.status, 401);
    r = await t.call('/api/login', { method: 'POST', body: { password: 'nope' } });
    assert.equal(r.status, 401);
    r = await t.call('/api/login', { method: 'POST', body: { password: 'correct horse battery' } });
    assert.equal(r.status, 200);
    assert.equal((await t.call('/api/state')).status, 200);
  } finally { await t.close(); }
  const u = await start(web);
  try {
    const r = await u.call('/api/state', { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(r.status, 401);
  } finally { await u.close(); }
  assert.equal(staticFile('/app/../server.mjs'), null);
  assert.equal(staticFile('/data/config.json'), null);
  assert.ok(staticFile('/app/'));
});
