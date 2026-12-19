// Look-alike domains: versions of your domain names that copycat stores often
// register, like yourbrand-outlet.com or yuorbrand.com. Ferret checks which of
// them exist (have an address in DNS); those get read like any other page.
import dns from 'node:dns';

const WORDS = ['shop', 'store', 'outlet', 'sale', 'official', 'deals', 'online', 'us', 'uk'];
const TLDS = ['com', 'net', 'shop', 'store', 'co', 'online', 'top', 'xyz'];

/** Splits "brand.co.uk" into its name and ending. */
export function splitDomain(domain) {
  const d = String(domain).toLowerCase().replace(/^www\./, '');
  const two = /\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.exec(d);
  const tld = two ? two[0].slice(1) : d.split('.').pop();
  return { label: d.slice(0, d.length - tld.length - 1).split('.').pop(), tld };
}

/** Up to `max` look-alikes of a domain, most likely first. */
export function lookalikes(domain, max = 60) {
  const { label, tld } = splitDomain(domain);
  if (!label || label.length < 3) return [];
  const out = new Set();
  for (const w of WORDS) { out.add(`${label}-${w}.${tld}`); out.add(`${label}${w}.${tld}`); }
  for (const t of TLDS) if (t !== tld) out.add(`${label}.${t}`);
  for (let i = 0; i < label.length; i++) {
    out.add(`${label.slice(0, i)}${label.slice(i + 1)}.${tld}`);
    if (i < label.length - 1) out.add(`${label.slice(0, i)}${label[i + 1]}${label[i]}${label.slice(i + 2)}.${tld}`);
    out.add(`${label.slice(0, i)}${label[i]}${label[i]}${label.slice(i + 1)}.${tld}`);
  }
  out.delete(`${label}.${tld}`);
  return [...out].filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) && !d.startsWith('-')).slice(0, max);
}

/** How alike two names are: the number of single-letter edits between them. */
export function editDistance(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}

/** True if a domain looks like one of the brand's: contains its name, or is one or two letters off. */
export function looksLike(domain, official) {
  const d = splitDomain(domain).label;
  return official.some((o) => { const l = splitDomain(o).label; return l.length >= 4 && (d.includes(l) || (d.length >= 4 && editDistance(d, l) <= Math.min(2, Math.floor(l.length / 4)))); });
}

/** Which of the domains exist. resolve is for the tests. */
export async function existing(domains, { resolve = (d) => dns.promises.resolve4(d), concurrency = 8 } = {}) {
  const found = [];
  let i = 0;
  const worker = async () => {
    while (i < domains.length) {
      const d = domains[i++];
      try { const a = await Promise.race([resolve(d), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 4000))]); if (a?.length) found.push(d); } catch { /* not registered or no address */ }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return domains.filter((d) => found.includes(d));
}
