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

  // Where is this restaurant? In order of trust: its own address, the city in its
  // name or URL, near the user (delivery range), the configured default region.
  // Also records on q what the chosen provider should know about the location.
  function pickProvider(q, settings) {
    if (q.lat != null || q.city || q.zip) {
      const loc = { lat: q.lat, lng: q.lng, city: q.city, state: q.state, zip: q.zip };
      const provider = RH.providers.find((x) => x.covers(loc)) || null;
      if (provider && q.city) q.city = provider.canonCity(q.city);
      return { provider, known: true };
    }

    let assumed = settings.home && RH.providers.find((x) => x.covers({ lat: settings.home.lat, lng: settings.home.lng }));
    assumed = assumed || providerById(settings.defaultProvider) || RH.providers[0];

    let found = null; // {city, provider}
    for (const provider of [assumed, ...RH.providers.filter((p) => p !== assumed)]) {
      const city = RH.match.findCity(q, provider.cities || []);
      if (city && (!found || city.length > found.city.length)) found = { city, provider };
    }
    // Neighbouring towns count only where the URL adds them to the name; "Cafe
    // Fremont" may well be somewhere else.
    const outside = assumed.notCities && RH.match.findCity({ ...q, nameHint: [], display: [] }, assumed.notCities);
    if (outside && (!found || outside.length > found.city.length) && outside.split(' ').every((t) => q.extra.includes(t))) {
      return { provider: null, known: true, where: outside };
    }
    if (found) {
      q.hintCity = found.provider.canonCity(found.city);
      return { provider: found.provider, known: true };
    }
    // The URL should end in a city, and it's one we don't recognize.
    if (q.hintHasCity && q.extra.length) q.regionDoubt = q.extra.join(' ');
    return { provider: assumed, known: false };
  }

  const titleCase = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

  async function lookup(msg) {
    const settings = await getSettings();
    const key = JSON.stringify([msg.name, msg.hint, msg.hintHasCity, msg.address, settings.home, settings.defaultProvider]);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

    const value = await resolve(msg, settings);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  async function resolve(msg, settings) {
    const q = RH.match.buildQuery({ name: msg.name, hint: msg.hint, hintHasCity: msg.hintHasCity, address: msg.address, home: settings.home });
    if (!q.tokens.length) return { status: 'notfound', query: q.name || msg.name };

    const { provider, known, where } = pickProvider(q, settings);
    if (!provider) {
      const a = msg.address || {};
      return { status: 'nocoverage', query: q.name, where: titleCase(where) || [a.city, a.state].filter(Boolean).join(', ') };
    }

    const found = await provider.lookup(q);
    const base = {
      query: q.name,
      provider: describe(provider),
      locationKnown: known,
      address: q.addr ? [msg.address.street, msg.address.city].filter(Boolean).join(', ') : null,
    };
    return found && found.matches.length
      ? { status: 'ok', ...base, ...found }
      : { status: 'notfound', ...base, elsewhere: found ? found.elsewhere : 0 };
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
