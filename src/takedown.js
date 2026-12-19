// Who to ask, and what to say. Ferret looks up a copy's registrar and hosting
// company through RDAP (the public registration lookup that replaced WHOIS), and
// drafts a notice. Ferret never sends anything: you check, sign and send it.
import dns from 'node:dns';

const vcardValue = (entity, key) => entity?.vcardArray?.[1]?.find((x) => x[0] === key)?.[3];
function abuseOf(entity) {
  for (const e of entity?.entities ?? []) if ((e.roles ?? []).includes('abuse')) return vcardValue(e, 'email') ?? '';
  return '';
}

/** Registrar and hosting contacts for a domain. Any part that can't be found is left empty. */
export async function contactsFor(domain, { fetch: doFetch = fetch, base = 'https://rdap.org', resolve = (d) => dns.promises.resolve4(d) } = {}) {
  const out = { registrar: '', registrarAbuse: '', host: '', hostAbuse: '', ip: '' };
  const get = async (path) => {
    const r = await doFetch(`${base}${path}`, { headers: { Accept: 'application/rdap+json, application/json' }, redirect: 'follow', signal: AbortSignal.timeout(15e3) });
    return r.ok ? r.json() : null;
  };
  try {
    const j = await get(`/domain/${encodeURIComponent(domain)}`);
    const reg = (j?.entities ?? []).find((e) => (e.roles ?? []).includes('registrar'));
    if (reg) { out.registrar = vcardValue(reg, 'fn') ?? ''; out.registrarAbuse = abuseOf(reg); }
  } catch { /* the lookup isn't available for every ending */ }
  try {
    const [ip] = await resolve(domain);
    if (ip) {
      out.ip = ip;
      const j = await get(`/ip/${ip}`);
      out.host = j?.name ?? (j?.entities ?? []).map((e) => vcardValue(e, 'fn')).find(Boolean) ?? '';
      for (const e of j?.entities ?? []) { if ((e.roles ?? []).includes('abuse')) out.hostAbuse ||= vcardValue(e, 'email') ?? ''; out.hostAbuse ||= abuseOf(e); }
    }
  } catch { /* no address */ }
  return out;
}

/** Where to report a store built on a platform. */
export function platformAdvice(platform) {
  const tips = {
    Shopify: 'This store runs on Shopify. Shopify takes intellectual property complaints through its own online form; search "Shopify report intellectual property" to find it, and paste in the notice below.',
    WooCommerce: 'This store runs on WooCommerce, which the store hosts itself. Send the notice to the hosting company below.',
    Wix: 'This store runs on Wix. Wix takes copyright and trademark complaints through its own online form; search "Wix report copyright infringement".',
    Squarespace: 'This store runs on Squarespace. Squarespace takes copyright complaints through its own online form; search "Squarespace copyright infringement".',
    BigCommerce: 'This store runs on BigCommerce. Send the notice to BigCommerce\'s abuse team; search "BigCommerce report intellectual property".',
  };
  return tips[platform] ?? '';
}

/** A draft notice. kind is copyright (photos and words) or trademark (the brand name). */
export function draftNotice({ kind = 'copyright', brand, finding, product, contact = {} }) {
  const who = contact.name || '[Your full name]';
  const org = brand.name || '[Your company]';
  const yours = brand.domains.map((d) => `https://${d}`).join(', ') || '[your website]';
  const what = kind === 'trademark'
    ? `the ${org} trademark${brand.trademark ? ` (registration ${brand.trademark})` : ''}, used without permission to sell products that are not ours`
    : `${product ? `photos and descriptions of our product "${product.name}"` : 'photos and descriptions of our products'}, first published on ${yours}`;
  const lines = [
    `Subject: ${kind === 'trademark' ? 'Trademark' : 'Copyright'} infringement report: ${finding.domain}`,
    '',
    'Hello,',
    '',
    `I represent ${org}. The page below uses ${what}:`,
    '',
    `  ${finding.url}`,
    '',
    kind === 'trademark'
      ? `${org} has not authorised this site to use its name. The page uses it in a way that is likely to make shoppers think the products come from us.`
      : `Our original work is at ${product?.url || yours}. ${finding.photo ? `The photo on the page above matches our product photo.` : 'The page copies our wording.'}`,
    '',
    'Please remove or disable access to this material.',
    '',
    kind === 'copyright' ? 'I have a good faith belief that the use described above is not authorised by the copyright owner, its agent or the law. The information in this notice is accurate, and under penalty of perjury, I am the owner, or authorised to act on behalf of the owner, of the copyright that is allegedly infringed.' : 'I have a good faith belief that this use of our trademark is not authorised by us, our agent or the law, and the information in this notice is accurate.',
    '',
    `${who}`,
    `${org}`,
    contact.email || '[Your email address]',
    contact.address || '[Your postal address]',
    contact.phone || '[Your phone number]',
    '',
    '[Your signature]',
  ];
  return lines.join('\n');
}
