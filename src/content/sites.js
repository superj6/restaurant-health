// Per-site knowledge: how to recognize a link to a restaurant and pull its
// name out of the surrounding card. Detection keys off URL shape rather than
// CSS class names, which these sites regenerate on every deploy.
(function (root) {
  const RH = (root.RH = root.RH || {});

  const LOCALE = '(?:/[a-z]{2}(?:-[a-zA-Z]{2})?)?';

  RH.SITES = [
    {
      id: 'doordash',
      host: /(^|\.)(doordash\.com|trycaviar\.com)$/,
      // /store/chipotle-mexican-grill-san-jose-282104/
      storePath: new RegExp(`^${LOCALE}/store/([^/?#]+)`),
      slugWords: (slug) => slug.replace(/-\d+$/, ''),
      nameSelectors: ['[data-telemetry-id="store.name"]', '[data-anchor-id="StoreName"]'],
    },
    {
      id: 'ubereats',
      host: /(^|\.)(ubereats\.com|postmates\.com)$/,
      // /store/chipotle-mexican-grill-369-s-winchester-blvd/AbCdEf123
      storePath: new RegExp(`^${LOCALE}/store/([^/?#]+)`),
      slugWords: (slug) => slug,
      nameSelectors: [],
    },
    {
      id: 'grubhub',
      host: /(^|\.)(grubhub\.com|seamless\.com)$/,
      // /restaurant/chipotle-369-s-winchester-blvd-san-jose/1234567
      storePath: /^\/restaurant\/([^/?#]+)/,
      slugWords: (slug) => slug,
      nameSelectors: ['[data-testid="restaurant-name"]'],
    },
  ];

  RH.siteFor = (hostname) => RH.SITES.find((s) => s.host.test(hostname)) || null;
})(typeof globalThis !== 'undefined' ? globalThis : this);
