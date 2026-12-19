// One scan: search for the brand's products and words, read each page found,
// compare its photos with the product photos, check look-alike domains, and
// score what's left. Anything scoring 30 or more becomes a finding to review.
import { queriesFor } from './search.js';
import { readHtml } from './page.js';
import { similarity, MATCH } from './photos.js';
import { lookalikes, looksLike, existing } from './lookalikes.js';

export const LIKELY = 60;
export const SHOW = 30;
export const SKIP = ['wikipedia.org', 'reddit.com', 'youtube.com', 'facebook.com', 'instagram.com', 'x.com', 'twitter.com', 'linkedin.com', 'tiktok.com', 'pinterest.com', 'quora.com', 'medium.com'];
const MARKETPLACES = { 'amazon.': 'Amazon', 'ebay.': 'eBay', 'etsy.com': 'Etsy', 'aliexpress.': 'AliExpress', 'walmart.com': 'Walmart', 'temu.com': 'Temu', 'wish.com': 'Wish', 'dhgate.com': 'DHgate', 'shein.com': 'Shein' };

export const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const under = (host, domains) => domains.some((d) => host === d || host.endsWith(`.${d}`));
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ');

/** Scores a page against the brand. Returns {score, reasons, photo}. */
export function scorePage({ host, page, brand, products, photoHashes = [] }) {
  const reasons = [];
  let score = 0;
  let photo = null;
  for (const f of photoHashes) {
    for (const p of products) {
      if (!p.photo) continue;
      const s = similarity(f.hash, p.photo);
      if (s >= MATCH && (!photo || s > photo.similarity)) photo = { productId: p.id, product: p.name, similarity: +s.toFixed(2), imageUrl: f.url };
    }
  }
  if (photo) { score += 60; reasons.push(`Uses your photo of ${photo.product} (${Math.round(photo.similarity * 100)}% match)`); }
  if (looksLike(host, brand.domains)) { score += 25; reasons.push('The address looks like yours'); }
  const text = norm(`${page.title} ${page.text}`);
  if (brand.name && norm(page.title).includes(norm(brand.name))) { score += 15; reasons.push('Your brand name is in the page title'); } else if (brand.name && text.includes(norm(brand.name))) { score += 5; reasons.push('Your brand name is on the page'); }
  const phrases = [...brand.phrases, ...products.map((p) => p.phrase).filter(Boolean)];
  const copied = phrases.filter((ph) => ph.length >= 12 && text.includes(norm(ph)));
  if (copied.length) { score += 20 + 5 * Math.min(3, copied.length - 1); reasons.push(`Copies your words: "${copied[0]}"${copied.length > 1 ? ` and ${copied.length - 1} more` : ''}`); }
  const named = products.filter((p) => p.name.length >= 4 && norm(page.title).includes(norm(p.name)));
  if (named.length) { score += 10; reasons.push(`Your product name is in the title: ${named[0].name}`); }
  if (page.shop && score > 0) { score += 10; reasons.push(`Sells online${page.price ? `, prices like ${page.price}` : ''}`); }
  return { score: Math.min(100, score), reasons, photo };
}

/**
 * Runs a scan. deps: {search(query) -> results, fetchPage(url) -> {status,url,type,body},
 * hashImage(buffer) -> {hash} or null, resolve(domain), searchesLeft}.
 */
export async function runScan({ brand, products, deps, maxPages = 40, maxImages = 12, onProgress = () => {} }) {
  const out = { searches: 0, candidates: 0, findings: [], errors: [] };
  const skip = [...brand.domains, ...SKIP, ...brand.excludes];
  const candidates = new Map();
  const add = (url, why) => {
    const host = hostOf(url);
    if (!host || under(host, skip)) return;
    const key = url.replace(/#.*$/, '');
    if (!candidates.has(key)) candidates.set(key, { url: key, host, from: why });
  };
  // 1. Searches, within what's left this month.
  const queries = queriesFor(brand, products).slice(0, Math.max(0, deps.searchesLeft));
  for (const q of queries) {
    onProgress(`Searching for ${q}`);
    try { const r = await deps.search(q); out.searches++; for (const x of r) add(x.url, q); } catch (e) { out.errors.push(e.message); out.searches++; if (/turned down|limit/.test(e.message)) break; }
  }
  // 2. Look-alike domains that exist.
  try {
    const alike = [...new Set(brand.domains.flatMap((d) => lookalikes(d, 40)))];
    for (const d of await existing(alike, { resolve: deps.resolve })) add(`https://${d}/`, 'look-alike domain');
  } catch (e) { out.errors.push(`Couldn't check look-alike domains: ${e.message}`); }
  out.candidates = candidates.size;
  // 3. Read each page, compare photos, score.
  for (const c of [...candidates.values()].slice(0, maxPages)) {
    onProgress(`Reading ${c.url}`);
    let page;
    let finalUrl = c.url;
    let html = '';
    try {
      const r = await deps.fetchPage(c.url);
      finalUrl = r.url;
      if (r.status >= 400) { if (c.from === 'look-alike domain') continue; page = { title: '', text: '', images: [], shop: false }; } else {
        html = r.body.toString('utf8');
        page = /html|xml|^$/.test(r.type) ? readHtml(html, r.url) : { title: '', text: '', images: [], shop: false };
      }
    } catch (e) { if (c.from !== 'look-alike domain') out.errors.push(`Couldn't read ${c.host}: ${e.message}`); continue; }
    const host = hostOf(finalUrl);
    if (under(host, skip)) continue;
    const photoHashes = [];
    if (products.some((p) => p.photo) && deps.hashImage) {
      for (const img of page.images.slice(0, maxImages)) {
        try { const h = await deps.hashImage(img); if (h) photoHashes.push({ url: img, hash: h.hash }); } catch { /* skip pictures that can't be read */ }
      }
    }
    const s = scorePage({ host, page, brand, products, photoHashes });
    if (c.from === 'look-alike domain' && s.score < SHOW && page.text.length > 200) { s.score = SHOW; s.reasons.push('A look-alike of your domain that has a website'); }
    if (s.score < SHOW) continue;
    const market = Object.entries(MARKETPLACES).find(([k]) => host.includes(k))?.[1] ?? '';
    out.findings.push({ url: finalUrl, domain: host, title: page.title, score: s.score, reasons: s.reasons, photo: s.photo, platform: market || page.platform, marketplace: Boolean(market), price: page.price, excerpt: page.text.slice(0, 600), html });
  }
  return out;
}
