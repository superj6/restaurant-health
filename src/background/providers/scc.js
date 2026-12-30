// Santa Clara County Department of Environmental Health.
// The county's dataset is small enough (~10k facilities) to cache whole, so
// name matching is done locally and only violation details are fetched live.
(function (root) {
  const RH = (root.RH = root.RH || {});
  const M = RH.match;

  const BASE = 'https://data.sccgov.org/resource';
  const BUSINESS = 'vuw7-jmjk';
  const INSPECTIONS = '2u2d-8jej';
  const INSPECTION_ID = ['inpsection_id', 'inspection_id']; // the county's spelling, and the one they might fix it to
  const VIOLATIONS = 'wkaa-4ccv';
  const STORAGE_KEY = 'scc_index_v1';
  const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
  const KEEP_INSPECTIONS = 5;
  const COMMON_DF = 1500;

  const PLACARD = {
    G: { tier: 'good', label: 'PASS' },
    Y: { tier: 'warn', label: 'CONDITIONAL PASS' },
    R: { tier: 'bad', label: 'CLOSED' },
  };

  const CITIES = new Set([
    'SAN JOSE', 'SANTA CLARA', 'SUNNYVALE', 'MOUNTAIN VIEW', 'PALO ALTO', 'MILPITAS', 'CUPERTINO',
    'CAMPBELL', 'LOS GATOS', 'SARATOGA', 'LOS ALTOS', 'LOS ALTOS HILLS', 'MORGAN HILL', 'GILROY',
    'MONTE SERENO', 'STANFORD', 'SAN MARTIN', 'ALVISO', 'COYOTE',
  ]);
  // Within delivery range of the county line, or inside the bounding box below,
  // but inspected by someone else.
  const NOT_HERE = new Set([
    'FREMONT', 'NEWARK', 'UNION CITY', 'HAYWARD', 'PLEASANTON', 'DUBLIN', 'OAKLAND', 'BERKELEY', 'SAN LEANDRO',
    'MENLO PARK', 'EAST PALO ALTO', 'REDWOOD CITY', 'ATHERTON', 'PORTOLA VALLEY', 'WOODSIDE', 'SAN CARLOS', 'BELMONT',
    'FOSTER CITY', 'SAN MATEO', 'BURLINGAME', 'MILLBRAE', 'SAN BRUNO', 'DALY CITY', 'SOUTH SAN FRANCISCO', 'SAN FRANCISCO',
    'HALF MOON BAY', 'SANTA CRUZ', 'SCOTTS VALLEY', 'CAPITOLA', 'SOQUEL', 'APTOS', 'FELTON', 'BOULDER CREEK', 'BEN LOMOND', 'WATSONVILLE',
  ]);
  const ZIPS = /^(940(22|23|24|35|39|40|41|42|43|85|86|87|88|89)|943(01|02|04|05|06|09)|950(02|08|09|11|13|14|15|20|21|26|30|31|32|35|36|37|38|42|44|46|5\d|70|71)|951\d\d)$/;

  let raw = null; // {fetchedAt, biz, insp}
  let index = null; // derived search structures
  let loading = null;
  let refreshing = null;

  const fetchJson = (url, opts) => RH.fetchJson(url, { label: 'Santa Clara County data', ...opts });

  async function downloadInspections() {
    let failure;
    for (const id of INSPECTION_ID) {
      try {
        const rows = await fetchJson(
          `${BASE}/${INSPECTIONS}.json?$select=business_id,${id} as id,date,score,result,type&$order=date DESC&$limit=200000`,
          { timeout: 60000 }
        );
        return rows;
      } catch (e) {
        if (e.status !== 400) throw e;
        failure = e; // no such column; try the other spelling
      }
    }
    throw failure;
  }

  async function download() {
    const [biz, insp] = await Promise.all([
      fetchJson(`${BASE}/${BUSINESS}.json?$select=business_id,name,address,city,postal_code,latitude,longitude&$limit=50000`, { timeout: 60000 }),
      downloadInspections(),
    ]);
    // Never let an empty or half-published dataset replace a good cached copy.
    if (biz.length < 1000 || insp.length < 1000) throw new Error('Santa Clara County returned an incomplete dataset');
    const byBiz = {};
    for (const r of insp) {
      const list = byBiz[r.business_id] || (byBiz[r.business_id] = []);
      if (list.length < KEEP_INSPECTIONS) {
        list.push([r.date, r.score != null ? Number(r.score) : null, r.result || null, r.type || '', r.id]);
      }
    }
    return {
      fetchedAt: Date.now(),
      biz: biz.map((b) => [
        b.business_id, b.name, b.address || '', b.city || '', b.postal_code || '',
        b.latitude ? Number(b.latitude) : null, b.longitude ? Number(b.longitude) : null,
      ]),
      insp: byBiz,
    };
  }

  function buildIndex(data) {
    const cands = [];
    const postings = new Map();
    const byNumber = new Map(); // house number -> facilities
    for (const b of data.biz) {
      const latest = (data.insp[b[0]] || [])[0];
      const cand = M.prepare({
        id: b[0], name: b[1], address: b[2], city: b[3], zip: b[4], lat: b[5], lng: b[6], last: latest ? latest[0] : '',
      });
      const i = cands.push(cand) - 1;
      if (cand.addr.num) {
        const same = byNumber.get(cand.addr.num);
        if (same) same.push(i);
        else byNumber.set(cand.addr.num, [i]);
      }
      for (const t of new Set(cand.variants.flatMap((v) => v.tokens))) {
        const p = postings.get(t);
        if (p) p.push(i);
        else postings.set(t, [i]);
      }
    }
    const n = cands.length;
    const weight = (t) => {
      const p = postings.get(t);
      // A word the county has never recorded is probably app-side decoration, so
      // don't let it outweigh genuinely rare words that do match.
      return Math.log(1 + n / (p ? p.length : 5));
    };
    return { cands, postings, byNumber, weight };
  }

  async function refresh() {
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const data = await download();
          raw = data;
          index = buildIndex(data);
          await browser.storage.local.set({ [STORAGE_KEY]: data });
          return status();
        } finally {
          refreshing = null;
        }
      })();
    }
    return refreshing;
  }

  async function ensureIndex() {
    if (index) {
      if (Date.now() - raw.fetchedAt > MAX_AGE_MS) refresh().catch(() => {});
      return index;
    }
    if (!loading) {
      loading = (async () => {
        try {
          const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
          if (stored && stored.biz && stored.biz.length) {
            raw = stored;
            index = buildIndex(stored);
            if (Date.now() - stored.fetchedAt > MAX_AGE_MS) refresh().catch(() => {});
          } else {
            await refresh();
          }
          return index;
        } finally {
          loading = null;
        }
      })();
    }
    return loading;
  }

  function status() {
    return raw
      ? { loaded: true, fetchedAt: raw.fetchedAt, facilities: raw.biz.length }
      : { loaded: false };
  }

  function fmtDate(yyyymmdd) {
    return yyyymmdd && yyyymmdd.length === 8
      ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`
      : null;
  }

  function summarize(cand, score) {
    const rows = (raw.insp[cand.id] || []).map((r) => {
      const p = PLACARD[r[2]] || { tier: null, label: null };
      return { date: fmtDate(r[0]), score: r[1], tier: p.tier, label: p.label, type: titleCase(r[3]), id: r[4] };
    });
    const placard = rows.find((r) => r.tier);
    const scored = rows.find((r) => r.score != null);
    return {
      business: { id: cand.id, name: cand.name, address: cand.address, city: titleCase(cand.city), lat: cand.lat, lng: cand.lng },
      rating: placard
        ? { tier: placard.tier, label: placard.label, date: placard.date }
        : { tier: 'unknown', label: 'NO RECENT INSPECTION', date: null },
      score: scored ? { value: scored.score, text: `${scored.score} / 100`, date: scored.date } : null,
      inspections: rows,
      violations: null,
      match: score,
    };
  }

  function titleCase(s) {
    return String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }

  async function addViolations(summary) {
    const insp = summary.inspections.find((r) => r.score != null) || summary.inspections[0];
    if (!insp) return;
    try {
      const rows = await fetchJson(`${BASE}/${VIOLATIONS}.json?inspection_id=${encodeURIComponent(insp.id)}&$limit=100`);
      summary.violations = rows
        .map((v) => ({
          code: v.code || '',
          description: v.description || '',
          critical: v.critical === true || v.critical === 'true',
          comment: v.violation_comment || '',
        }))
        .sort((a, b) => Number(b.critical) - Number(a.critical));
      summary.violationsDate = insp.date;
    } catch (e) {
      summary.violations = null;
    }
  }

  function candidateIds(q, idx) {
    // Very common tokens ("RESTAURANT") are skipped; they can't carry a match alone.
    const ids = new Set();
    for (const t of new Set(q.variants.flatMap((v) => v.tokens))) {
      for (const [u, p] of idx.postings) {
        if (p.length <= COMMON_DF && M.tokSim(t, u) > 0) for (const i of p) ids.add(i);
      }
    }
    // Whoever is registered at the restaurant's own address is always worth a look.
    if (q.addr && q.addr.num) for (const i of idx.byNumber.get(q.addr.num) || []) ids.add(i);
    return ids;
  }

  async function lookup(q) {
    const idx = await ensureIndex();
    const score = (cand) => ({ cand, score: M.scoreCandidate(q, cand, idx.weight) });
    let decision = M.decide([...candidateIds(q, idx)].map((i) => score(idx.cands[i])), q);
    if (!decision || !decision.matches.length || decision.byAddress) {
      // Nothing shares a word ("PHOHANOI" vs "PHO HA NOI"): fall back to a full scan.
      const wide = M.decide(idx.cands.map(score), q);
      if (wide && (wide.matches.length || !decision)) decision = wide;
    }
    if (!decision || !decision.matches.length) return decision;
    const matches = decision.matches.map((m) => summarize(m.cand, m.score));
    if (!decision.ambiguous) await addViolations(matches[0]);
    return { ...decision, matches };
  }

  // Centroid of facilities in a zip code; lets the options page geocode without a geocoder.
  async function zipCentroid(zip) {
    const idx = await ensureIndex();
    let n = 0;
    let lat = 0;
    let lng = 0;
    for (const c of idx.cands) {
      if (c.zip.slice(0, 5) === zip && c.lat != null) {
        n++;
        lat += c.lat;
        lng += c.lng;
      }
    }
    return n ? { lat: lat / n, lng: lng / n } : null;
  }

  RH.providers = RH.providers || [];
  RH.providers.push({
    id: 'scc',
    label: 'Santa Clara County, CA',
    agency: 'Santa Clara County Dept. of Environmental Health',
    url: 'https://services.sccgov.org/facilityinspection',
    scale: 'Placard: green = pass, yellow = conditional pass, red = closed. Score out of 100, higher is better.',
    cities: CITIES,
    notCities: NOT_HERE,
    canonCity: (c) => c,
    // City and ZIP are exact; the box is only for when neither is known.
    covers(loc) {
      if (loc.state && loc.state !== 'CA' && loc.state !== 'CALIFORNIA') return false;
      if (loc.city && CITIES.has(loc.city)) return true;
      if (loc.city && NOT_HERE.has(loc.city)) return false;
      if (loc.zip) return ZIPS.test(loc.zip);
      return loc.lat != null && loc.lat > 36.89 && loc.lat < 37.49 && loc.lng > -122.21 && loc.lng < -121.2;
    },
    lookup,
    ensureIndex,
    refresh,
    status,
    zipCentroid,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
