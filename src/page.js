// Reads a web page the way Ferret is allowed to: only public addresses (never
// private, loopback or other internal ones), at most a few redirects, a size
// limit and a time limit, with a User-Agent that says who's asking.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';

export const USER_AGENT = 'Ferret/1.0 (+https://github.com/amancollective/ferret; a brand checking for copies of its own products)';
export class BlockedAddress extends Error {}

/** True for addresses that aren't on the public internet. */
export function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x.startsWith('::ffff:')) return isPrivate(x.slice(7));
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('2001:db8') || x.startsWith('64:ff9b');
  }
  return true;
}

function publicLookup(allowPrivate, hosts = {}) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    const fixed = hosts[hostname];
    const find = fixed ? (h, o, done) => done(null, [{ address: fixed, family: net.isIPv6(fixed) ? 6 : 4 }]) : dns.lookup;
    find(hostname, { ...options, all: true }, (err, list) => {
      if (err) return cb(err);
      const ok = list.filter((a) => allowPrivate || !isPrivate(a.address));
      if (!ok.length) return cb(new BlockedAddress(`${hostname} points to a private address, which Ferret doesn't read.`));
      if (options.all) return cb(null, ok);
      cb(null, ok[0].address, ok[0].family);
    });
  };
}

/**
 * A page fetcher. get(url) answers {status, url, type, body} with the final address
 * after redirects, or throws. Bodies are cut at maxBytes.
 */
export function makeFetcher({ allowPrivate = false, timeout = 10000, maxBytes = 1.5 * 1048576, redirects = 3, hosts } = {}) {
  const lookup = publicLookup(allowPrivate, hosts);
  const once = (url, max) => new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('Only web addresses can be read.'));
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && !allowPrivate && isPrivate(u.hostname.replace(/^\[|\]$/g, ''))) return reject(new BlockedAddress('That address is private.'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', lookup, timeout, headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.5', 'Accept-Language': 'en' } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { if (size < max) { chunks.push(c); size += c.length; } else res.destroy(); });
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).subarray(0, max), url: u.href });
      res.on('end', done);
      res.on('close', done);
      res.on('error', done);
    });
    req.on('timeout', () => req.destroy(new Error(`${u.host} didn't answer within ${Math.round(timeout / 1000)} seconds.`)));
    req.on('error', reject);
    req.end();
  });
  return async (url, { max = maxBytes } = {}) => {
    let current = url;
    for (let i = 0; i <= redirects; i++) {
      const r = await once(current, max);
      if (r.status >= 300 && r.status < 400 && r.headers.location) { current = new URL(r.headers.location, current).href; continue; }
      return { status: r.status, url: r.url, type: String(r.headers['content-type'] ?? ''), body: r.body };
    }
    throw new Error('Too many redirects.');
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => { try { return e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m; } catch { return m; } });

/** Pulls what Ferret needs out of HTML: title, visible text, image addresses and store clues. */
export function readHtml(html, baseUrl) {
  const s = String(html);
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1] ?? '').replace(/\s+/g, ' ').trim()).slice(0, 300);
  const meta = (name) => decode(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i').exec(s)?.[1] ?? new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i').exec(s)?.[1] ?? '');
  const text = decode(s.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 200000);
  const images = [];
  const add = (src) => { if (!src || src.startsWith('data:')) return; try { const u = new URL(decode(src.trim()), baseUrl).href; if (/^https?:/.test(u) && !images.includes(u)) images.push(u); } catch { /* skip */ } };
  add(meta('og:image'));
  add(meta('twitter:image'));
  for (const m of s.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1] ?? /\bdata-src=["']([^"']+)["']/i.exec(tag)?.[1];
    add(src?.startsWith('//') ? `https:${src}` : src);
    if (images.length >= 30) break;
  }
  const platform = /cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i.test(s) ? 'Shopify' : /woocommerce/i.test(s) ? 'WooCommerce' : /wixstatic\.com|wix\.com/i.test(s) ? 'Wix' : /squarespace/i.test(s) ? 'Squarespace' : /bigcommerce/i.test(s) ? 'BigCommerce' : '';
  const shop = Boolean(platform) || /add to cart|add to bag|buy now|checkout|in stock|shopping cart/i.test(text);
  const price = /(?:[$£€]\s?\d{1,4}(?:[.,]\d{2})?|\d{1,4}(?:[.,]\d{2})?\s?(?:USD|EUR|GBP))/.exec(text)?.[0] ?? '';
  return { title: title || meta('og:title'), description: meta('description') || meta('og:description'), text, images, platform, shop, price };
}
