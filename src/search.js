// Web search with your own key: Brave Search API or SerpApi (Google results).
// Each call is one search from your monthly allowance with that service.

export class SearchError extends Error {}

export const SERVICES = {
  brave: { name: 'Brave Search', base: 'https://api.search.brave.com' },
  serpapi: { name: 'SerpApi', base: 'https://serpapi.com' },
};

/** Returns [{url, title, snippet}] for a query. */
export async function searchWeb({ service, key, query, count = 20, fetch: doFetch = fetch, base }) {
  const s = SERVICES[service];
  if (!s) throw new SearchError('Choose Brave Search or SerpApi in Settings.');
  if (!key) throw new SearchError(`Add your ${s.name} key in Settings.`);
  const root = (base || s.base).replace(/\/+$/, '');
  let res;
  try {
    if (service === 'brave') res = await doFetch(`${root}/res/v1/web/search?${new URLSearchParams({ q: query, count: String(Math.min(count, 20)) })}`, { headers: { Accept: 'application/json', 'X-Subscription-Token': key }, signal: AbortSignal.timeout(20e3) });
    else res = await doFetch(`${root}/search.json?${new URLSearchParams({ engine: 'google', q: query, num: String(count), api_key: key })}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30e3) });
  } catch (e) { throw new SearchError(`Couldn't reach ${s.name}: ${e.message}`); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    const msg = typeof j.error === 'string' ? j.error : j.error?.detail ?? j.message ?? `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new SearchError(`${s.name} turned down the key: ${msg}`);
    if (res.status === 429) throw new SearchError(`${s.name} says you've hit your plan's limit: ${msg}`);
    throw new SearchError(`${s.name} said: ${msg}`);
  }
  const list = service === 'brave' ? (j.web?.results ?? []).map((r) => ({ url: r.url, title: r.title, snippet: r.description })) : (j.organic_results ?? []).map((r) => ({ url: r.link, title: r.title, snippet: r.snippet }));
  return list.filter((r) => typeof r.url === 'string' && /^https?:\/\//.test(r.url)).map((r) => ({ url: r.url, title: strip(r.title), snippet: strip(r.snippet) }));
}
const strip = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 400);

/** The searches a scan runs for a brand and its products, most useful first. */
export function queriesFor(brand, products, max = 12) {
  const not = brand.domains.slice(0, 3).map((d) => `-site:${d}`).join(' ');
  const q = [];
  for (const p of products) {
    q.push(`"${p.name}" ${not}`.trim());
    if (p.phrase) q.push(`"${p.phrase}" ${not}`.trim());
  }
  for (const ph of brand.phrases) q.push(`"${ph}" ${not}`.trim());
  if (brand.name) q.push(`"${brand.name}" (outlet OR sale OR discount OR clearance) ${not}`.trim());
  for (const p of products) if (brand.name) q.push(`"${brand.name}" "${p.name}" ${not}`.trim());
  return [...new Set(q)].slice(0, max);
}
