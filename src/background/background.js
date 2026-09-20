// Message router: picks the inspection-data provider for a hovered restaurant,
// runs the lookup, and caches results for the session.
(function (root) {
  const RH = root.RH;
  const CACHE_TTL_MS = 6 * 3600 * 1000;
  const CACHE_MAX = 500;
  const cache = new Map();

  RH.DEFAULT_SETTINGS = {
    defaultProvider: 'scc',
    home: null, // {lat, lng, label}
    fetchStorePage: true,
    hoverDelay: 400,
  };

  async function getSettings() {
    const stored = (await browser.storage.local.get('settings')).settings || {};
    return { ...RH.DEFAULT_SETTINGS, ...stored };
  }

  const providerById = (id) => RH.providers.find((p) => p.id === id);
  const describe = (p) => ({ id: p.id, label: p.label, agency: p.agency, url: p.url, scale: p.scale });

  // Where is this restaurant? Its own address if known, otherwise assume it's
  // near the user (delivery range), otherwise the configured default region.
  function pickProvider(q, settings) {
    if (q.lat != null || q.city || q.zip) {
      const loc = { lat: q.lat, lng: q.lng, city: q.city, state: q.state, zip: q.zip };
      const p = RH.providers.find((x) => x.covers(loc));
      return { provider: p || null, known: true };
    }
    if (settings.home) {
      const p = RH.providers.find((x) => x.covers({ lat: settings.home.lat, lng: settings.home.lng }));
      if (p) return { provider: p, known: false };
    }
    return { provider: providerById(settings.defaultProvider) || RH.providers[0], known: false };
  }

  async function lookup(msg) {
    const settings = await getSettings();
    const q = RH.match.buildQuery({ name: msg.name, hint: msg.hint, address: msg.address, home: settings.home });
    if (!q.tokens.length) return { status: 'notfound', query: q.name };

    const { provider, known } = pickProvider(q, settings);
    if (!provider) {
      const where = [msg.address && msg.address.city, msg.address && msg.address.state].filter(Boolean).join(', ');
      return { status: 'nocoverage', query: q.name, where };
    }

    const key = JSON.stringify([provider.id, q.name, [...q.hintTokens].sort(), q.addr, q.lat, q.lng, settings.home]);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

    const found = await provider.lookup(q);
    const value = found
      ? { status: 'ok', query: q.name, provider: describe(provider), locationKnown: known, ...found }
      : { status: 'notfound', query: q.name, provider: describe(provider), locationKnown: known };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  const scc = () => providerById('scc');

  const handlers = {
    lookup,
    getSettings,
    async setSettings(msg) {
      await browser.storage.local.set({ settings: { ...(await getSettings()), ...msg.settings } });
      cache.clear();
      return getSettings();
    },
    providers: async () => RH.providers.map(describe),
    async sccStatus() {
      await scc().ensureIndex();
      return scc().status();
    },
    async sccRefresh() {
      const s = await scc().refresh();
      cache.clear();
      return s;
    },
    sccZip: (msg) => scc().zipCentroid(String(msg.zip || '').trim().slice(0, 5)),
  };

  browser.runtime.onMessage.addListener((msg) => {
    const h = msg && handlers[msg.type];
    if (!h) return undefined;
    return Promise.resolve(h(msg)).catch((e) => ({ status: 'error', error: String((e && e.message) || e) }));
  });

  browser.browserAction.onClicked.addListener(() => browser.runtime.openOptionsPage());

  // Warm the Santa Clara County index so the first hover is instant.
  scc().ensureIndex().catch(() => {});
})(typeof globalThis !== 'undefined' ? globalThis : this);
