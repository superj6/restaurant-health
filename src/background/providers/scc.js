// Santa Clara County Department of Environmental Health.
// The county's dataset is small enough (~10k facilities) to cache whole, so
// name matching is done locally and only violation details are fetched live.
(function (root) {
  const RH = (root.RH = root.RH || {});
  const M = RH.match;

  const BASE = 'https://data.sccgov.org/resource';
  const BUSINESS = 'vuw7-jmjk';
  const INSPECTIONS = '2u2d-8jej'; // note: the county misspells the id column "inpsection_id"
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
    'MONTE SERENO', 'STANFORD', 'SAN MARTIN', 'ALVISO',
  ]);

  let raw = null; // {fetchedAt, biz, insp}
  let index = null; // derived search structures
  let loading = null;
  let refreshing = null;

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`SCC data request failed (${res.status})`);
    return res.json();
  }

  async function download() {
    const [biz, insp] = await Promise.all([
      fetchJson(`${BASE}/${BUSINESS}.json?$select=business_id,name,address,city,postal_code,latitude,longitude&$limit=50000`),
      fetchJson(`${BASE}/${INSPECTIONS}.json?$select=business_id,inpsection_id,date,score,result,type&$order=date DESC&$limit=200000`),
    ]);
    const byBiz = {};
    for (const r of insp) {
      const list = byBiz[r.business_id] || (byBiz[r.business_id] = []);
      if (list.length < KEEP_INSPECTIONS) {
        list.push([r.date, r.score != null ? Number(r.score) : null, r.result || null, r.type || '', r.inpsection_id]);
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
    for (const b of data.biz) {
      const tokens = M.nameTokens(b[1]);
      const cand = {
        id: b[0], name: b[1], address: b[2], city: b[3], zip: b[4], lat: b[5], lng: b[6],
        tokens, addr: M.parseAddress(b[2]), cityTokens: M.plainTokens(b[3]),
      };
      const i = cands.push(cand) - 1;
      for (const t of new Set(tokens)) {
        const p = postings.get(t);
        if (p) p.push(i);
        else postings.set(t, [i]);
      }
    }
    const n = cands.length;
    const weight = (t) => {
      const p = postings.get(t);
      return Math.log(1 + n / (p ? p.length : 1));
    };
    return { cands, postings, weight };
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
    for (const t of q.tokens) {
      for (const [u, p] of idx.postings) {
        if (p.length <= COMMON_DF && M.tokSim(t, u) > 0) for (const i of p) ids.add(i);
      }
    }
    return ids;
  }

  async function lookup(q) {
    const idx = await ensureIndex();
    let scored = [];
    for (const i of candidateIds(q, idx)) {
      const cand = idx.cands[i];
      scored.push({ cand, score: M.scoreCandidate(q, cand, idx.weight) });
    }
    let decision = M.decide(scored);
    if (!decision) {
      // Nothing shares a token ("PHOHANOI" vs "PHO HA NOI"): fall back to a full scan.
      scored = idx.cands.map((cand) => ({ cand, score: M.scoreCandidate(q, cand, idx.weight) }));
      decision = M.decide(scored);
    }
    if (!decision) return null;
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
    covers(loc) {
      if (loc.lat != null) return loc.lat > 36.89 && loc.lat < 37.49 && loc.lng > -122.21 && loc.lng < -121.2;
      return (!loc.state || loc.state === 'CA' || loc.state === 'CALIFORNIA') && CITIES.has(loc.city);
    },
    lookup,
    ensureIndex,
    refresh,
    status,
    zipCentroid,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
