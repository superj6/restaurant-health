// Per-site knowledge: how to recognize a link to a restaurant and where its
// name tends to live. Detection keys off URL shape first; the few attribute
// selectors are hints that are allowed to go stale.
(function (root) {
  const RH = (root.RH = root.RH || {});

  const LOCALE = '(?:/[a-z]{2}(?:-[a-zA-Z]{2})?)?';

  function decode(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s; // stray "%" in a slug
    }
  }
  const words = (slug) => decode(slug).replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();

  // Each parse() returns {id, words, sub} or null. `id` identifies the store no
  // matter which of its URLs was used, `words` is the readable part of the slug,
  // and `sub` marks a page beneath the store (a menu item, say).
  RH.SITES = [
    {
      id: 'doordash',
      host: /(^|\.)(doordash\.com|trycaviar\.com)$/,
      // /store/chipotle-mexican-grill-san-jose-282104/   slug ends in city + store id
      // /store/chipotle-mexican-grill-san-jose-282104/1234567/   ... + menu id
      // /store/282104/                                   id only
      // /store/282104/item/99887766/                     menu item
      // /convenience/store/1741509/category/deals
      path: new RegExp(`^${LOCALE}(?:/convenience)?/store/([^/?#]+)((?:/[^/?#]+)*)/?$`),
      parse(m) {
        const slug = decode(m[1]);
        const id = /(?:^|-)(\d+)$/.exec(slug);
        return {
          id: id ? id[1] : slug.toLowerCase(),
          words: words(id ? slug.slice(0, id.index) : slug),
          sub: /\/[a-z]/i.test(m[2]), // a bare number after the slug is only a menu id
        };
      },
      slugEndsWithCity: true,
      // Feed cards (store-card-container) hold no link at all; they navigate by script.
      cardSelector: '[data-testid="store-card-container"], [data-anchor-id="StoreCard"], [data-testid="card.store"]',
      urlFor: (id) => `${location.origin}/store/${id}/`,
      nameSelectors: ['[data-telemetry-id="store.name"]', '[data-anchor-id="StoreName"]', '[data-testid="store-name"]'],
      headerSelectors: ['[data-testid="storeHeaderName"]', '[data-anchor-id="StoreHeaderName"]'],
    },
    {
      id: 'ubereats',
      host: /(^|\.)(ubereats\.com|postmates\.com)$/,
      // /store/chipotle-mexican-grill-369-s-winchester-blvd/AbCdEf123
      path: new RegExp(`^${LOCALE}/store/([^/?#]+)((?:/[^/?#]+)*)/?$`),
      parse(m) {
        const rest = m[2].split('/').filter(Boolean);
        return { id: rest[0] || decode(m[1]).toLowerCase(), words: words(m[1]), sub: rest.length > 1 };
      },
      cardSelector: '[data-testid="store-card"]',
      nameSelectors: [],
      headerSelectors: ['[data-testid="store-title-summary"] h1'],
    },
    {
      id: 'grubhub',
      host: /(^|\.)(grubhub\.com|seamless\.com)$/,
      // /restaurant/chipotle-369-s-winchester-blvd-san-jose/1234567
      path: /^\/restaurant\/([^/?#]+)((?:\/[^/?#]+)*)\/?$/,
      parse(m) {
        const rest = m[2].split('/').filter(Boolean);
        return { id: rest[0] || decode(m[1]).toLowerCase(), words: words(m[1]), sub: rest.length > 1 };
      },
      cardSelector: '[data-testid="restaurant-card"]',
      nameSelectors: ['[data-testid="restaurant-name"]'],
      headerSelectors: [],
    },
  ];

  RH.siteFor = (hostname) => RH.SITES.find((s) => s.host.test(hostname)) || null;

  // href -> {id, words, sub, url} when it points at a store on this site.
  RH.parseStoreUrl = function (site, href, base) {
    let u;
    try {
      u = new URL(href, base);
    } catch (e) {
      return null;
    }
    if (!/^https?:$/.test(u.protocol) || !site.host.test(u.hostname)) return null;
    const m = site.path.exec(u.pathname);
    return m ? { ...site.parse(m), url: u.origin + u.pathname } : null;
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
