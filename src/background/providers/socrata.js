// Jurisdictions too large to cache whole: query their Socrata open-data API by
// name (narrowed by location when known), then rank the rows locally.
// To add a jurisdiction, add a config to the list at the bottom.
(function (root) {
  const RH = (root.RH = root.RH || {});
  const M = RH.match;

  // Longest distinctive pieces of the name, split on apostrophes too so
  // "McDonald's" searches for MCDONALD and still hits "MCDONALD'S".
  function likeTerms(name) {
    const pieces = String(name || '')
      .replace(/[™®©℠]/g, '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .split(/[^A-Z0-9]+/)
      .filter((p) => p.length >= 3 && !/^\d+$/.test(p))
      // "Joes" has to find "JOE'S", and "Tacos" "TACO".
      .map((p) => (p.length >= 4 && p.endsWith('S') && !p.endsWith('SS') ? p.slice(0, -1) : p));
    const distinctive = pieces.filter((p) => !M.GENERIC.has(p) && !M.GENERIC.has(`${p}S`) && p !== 'THE' && p !== 'AND');
    const pool = distinctive.length ? distinctive : pieces;
    return [...new Set(pool)].sort((a, b) => b.length - a.length).slice(0, 2);
  }

  function makeProvider(cfg) {
    const query = (clauses, limit) =>
      RH.fetchJson(
        `https://${cfg.domain}/resource/${cfg.dataset}.json` +
          `?$where=${encodeURIComponent(clauses.join(' AND '))}` +
          `&$order=${encodeURIComponent(`${cfg.dateField} DESC`)}&$limit=${limit || 1500}`,
        { label: `${cfg.label} data` }
      );
    const nameClauses = (terms) => terms.map((t) => `upper(${cfg.nameField}) like '%${t}%'`);

    function group(rows) {
      const byBiz = new Map();
      for (const row of rows) {
        const r = cfg.toRecord(row);
        if (!r || !r.bizId || !r.date) continue;
        let b = byBiz.get(r.bizId);
        if (!b) {
          b = {
            ...M.prepare({ id: r.bizId, name: r.name, address: r.address, city: r.city, zip: r.zip, lat: r.lat, lng: r.lng, last: r.date }),
            inspections: new Map(),
          };
          byBiz.set(r.bizId, b);
        }
        const key = `${r.date}|${r.type}`;
        let insp = b.inspections.get(key);
        if (!insp) {
          insp = { date: r.date, type: r.type, tier: r.tier, label: r.label, score: r.score, scoreText: r.scoreText, violations: [] };
          b.inspections.set(key, insp);
        }
        if (r.date > b.last) b.last = r.date;
        for (const v of r.violations || []) insp.violations.push(v);
      }
      return [...byBiz.values()];
    }

    function summarize(b, score) {
      const inspections = [...b.inspections.values()].sort((x, y) => (x.date < y.date ? 1 : -1));
      const rated = inspections.find((i) => i.tier);
      const scored = inspections.find((i) => i.score != null);
      const withViolations = rated || inspections[0];
      return {
        business: { id: b.id, name: b.name, address: b.address, city: b.city, lat: b.lat, lng: b.lng },
        rating: rated
          ? { tier: rated.tier, label: rated.label, date: rated.date }
          : { tier: 'unknown', label: 'NOT YET GRADED', date: null },
        score: scored ? { value: scored.score, text: scored.scoreText, date: scored.date } : null,
        inspections: inspections.slice(0, 5).map(({ violations, ...rest }) => rest),
        violations: cfg.hasViolations && withViolations
          ? withViolations.violations.slice().sort((x, y) => Number(y.critical) - Number(x.critical))
          : null,
        violationsDate: withViolations ? withViolations.date : null,
        url: cfg.businessUrl ? cfg.businessUrl(b.id) : null,
        match: score,
      };
    }

    async function lookup(q) {
      const terms = likeTerms(q.name).length ? likeTerms(q.name) : likeTerms(q.slug.join(' '));
      const decide = (rows) => M.decide(group(rows).map((cand) => ({ cand, score: M.scoreCandidate(q, cand) })), q);
      const usable = (d) => d && d.matches.length && !d.byAddress;
      const near = (m) => `within_circle(${cfg.geoField}, ${q.lat}, ${q.lng}, ${m})`;
      const hasGeo = q.lat != null && !!cfg.geoField;
      const inZip = q.zip && cfg.zipField ? (cfg.zipIsNumber ? `${cfg.zipField}=${q.zip}` : `starts_with(${cfg.zipField}, '${q.zip}')`) : null;

      let decision = null;
      if (terms.length && (hasGeo || inZip)) {
        // Narrowing is only an optimization; if it fails, the wider search still answers.
        const rows = await query([...nameClauses(terms), hasGeo ? near(400) : inZip]).catch(() => []);
        decision = decide(rows);
      }
      if (!usable(decision)) {
        // Widen two ways at once: this name anywhere, and any name at this address.
        const wider = [];
        if (terms.length) wider.push(query(nameClauses(terms)));
        if (hasGeo) wider.push(query([near(75)], 3000).catch(() => []));
        const rows = (await Promise.all(wider)).flat();
        decision = decide(rows) || decision;
      }
      if (!decision && terms.length > 1) decision = decide(await query(nameClauses(terms.slice(0, 1))));
      if (!decision || !decision.matches.length) return decision;

      let matches = decision.matches.map((m) => summarize(m.cand, m.score));
      if (decision.ambiguous) {
        // These feeds keep closed locations forever; drop rivals last inspected
        // years before the freshest one.
        const year = (m) => Number((m.inspections[0] || {}).date?.slice(0, 4)) || 0;
        const newest = Math.max(...matches.map(year));
        matches = matches.filter((m) => year(m) >= newest - 3);
      }
      const ambiguous = matches.length > 1 || !!decision.byAddress;
      const settled = decision.ambiguous && !ambiguous; // only one of them is still open
      const confidence = settled && matches[0].match.name >= 0.9 && !q.regionDoubt ? 'high' : decision.confidence;
      return { ...decision, ambiguous, confidence, totalPeers: matches.length > 1 ? decision.totalPeers : 1, matches };
    }

    return {
      id: cfg.id, label: cfg.label, agency: cfg.agency, url: cfg.url, scale: cfg.scale,
      covers: cfg.covers, cities: cfg.cities, canonCity: cfg.canonCity || ((c) => c), lookup,
    };
  }

  const day = (iso) => (iso ? String(iso).slice(0, 10) : null);
  const num = (v) => (v != null && isFinite(Number(v)) ? Number(v) : null);
  const inBox = (loc, s, n, w, e) => loc.lat > s && loc.lat < n && loc.lng > w && loc.lng < e;

  const inState = (loc, ...names) => !loc.state || names.includes(loc.state);

  const NYC_ZIP = /^(100|101|102|103|104|111|112|113|114|116|1100[145])/;
  // City as written in addresses and URLs -> borough, which is what the city records.
  const BOROUGH = {
    'NEW YORK': 'MANHATTAN', 'NEW YORK CITY': 'MANHATTAN', NYC: 'MANHATTAN', MANHATTAN: 'MANHATTAN', BROOKLYN: 'BROOKLYN',
    BRONX: 'BRONX', 'THE BRONX': 'BRONX', 'STATEN ISLAND': 'STATEN ISLAND', QUEENS: 'QUEENS',
  };
  for (const n of ['ASTORIA', 'LONG ISLAND CITY', 'FLUSHING', 'FOREST HILLS', 'ELMHURST', 'EAST ELMHURST', 'JACKSON HEIGHTS',
    'REGO PARK', 'BAYSIDE', 'FRESH MEADOWS', 'KEW GARDENS', 'OZONE PARK', 'HOWARD BEACH', 'MASPETH', 'MIDDLE VILLAGE',
    'WHITESTONE', 'COLLEGE POINT', 'FAR ROCKAWAY', 'WOODHAVEN']) BOROUGH[n] = 'QUEENS';
  function nycTier(grade, score) {
    if (grade === 'A') return { tier: 'good', label: 'GRADE A' };
    if (grade === 'B') return { tier: 'warn', label: 'GRADE B' };
    if (grade === 'C') return { tier: 'bad', label: 'GRADE C' };
    if (score == null) return { tier: null, label: null };
    // Ungraded or grade pending: use the same point bands the letter grades use.
    const pending = grade === 'Z' || grade === 'P' ? 'PENDING · ' : 'UNGRADED · ';
    if (score <= 13) return { tier: 'good', label: `${pending}A-RANGE` };
    if (score <= 27) return { tier: 'warn', label: `${pending}B-RANGE` };
    return { tier: 'bad', label: `${pending}C-RANGE` };
  }

  const CONFIGS = [
    {
      id: 'nyc',
      label: 'New York City, NY',
      agency: 'NYC Dept. of Health and Mental Hygiene',
      url: 'https://a816-health.nyc.gov/ABCEatsRestaurants/',
      scale: 'Letter grade from violation points: 0–13 = A, 14–27 = B, 28+ = C. Lower points are better.',
      domain: 'data.cityofnewyork.us',
      dataset: '43nn-pn8j',
      nameField: 'dba',
      dateField: 'inspection_date',
      geoField: 'location',
      zipField: 'zipcode',
      hasViolations: true,
      businessUrl: (id) => `https://a816-health.nyc.gov/ABCEatsRestaurants/#!/Search/${encodeURIComponent(id)}`,
      cities: Object.keys(BOROUGH),
      canonCity: (c) => BOROUGH[c] || c,
      covers: (loc) => inState(loc, 'NY', 'NEW YORK') &&
        (loc.zip ? NYC_ZIP.test(loc.zip) : loc.city && BOROUGH[loc.city] ? true : loc.lat != null && inBox(loc, 40.47, 40.93, -74.27, -73.68)),
      toRecord(r) {
        const date = day(r.inspection_date);
        if (!date || date.startsWith('1900')) return null; // placeholder for never-inspected
        const score = num(r.score);
        const t = nycTier(r.grade, score);
        return {
          bizId: r.camis, name: r.dba, address: `${r.building || ''} ${r.street || ''}`.trim(), city: r.boro || '', zip: r.zipcode || '',
          lat: num(r.latitude), lng: num(r.longitude), date, type: r.inspection_type || '',
          tier: t.tier, label: t.label, score, scoreText: score != null ? `${score} violation pts` : null,
          violations: r.violation_description
            ? [{ code: r.violation_code || '', description: r.violation_description, critical: r.critical_flag === 'Critical', comment: '' }]
            : [],
        };
      },
    },
    {
      id: 'chicago',
      label: 'Chicago, IL',
      agency: 'Chicago Dept. of Public Health',
      url: 'https://data.cityofchicago.org/Health-Human-Services/Food-Inspections/4ijn-s7e5',
      scale: 'Result of the most recent inspection: pass, pass with conditions, or fail.',
      domain: 'data.cityofchicago.org',
      dataset: '4ijn-s7e5',
      nameField: 'dba_name',
      dateField: 'inspection_date',
      geoField: 'location',
      zipField: 'zip',
      zipIsNumber: true,
      hasViolations: true,
      cities: ['CHICAGO'],
      covers: (loc) => inState(loc, 'IL', 'ILLINOIS') &&
        (loc.city ? loc.city === 'CHICAGO' : loc.lat != null && inBox(loc, 41.64, 42.03, -87.95, -87.52)),
      toRecord(r) {
        const res = String(r.results || '');
        const t =
          res === 'Pass' ? { tier: 'good', label: 'PASS' }
          : res === 'Pass w/ Conditions' ? { tier: 'warn', label: 'PASS W/ CONDITIONS' }
          : res === 'Fail' ? { tier: 'bad', label: 'FAIL' }
          : { tier: null, label: null };
        const violations = String(r.violations || '')
          .split(' | ')
          .filter(Boolean)
          .map((v) => {
            const m = /^(\d+)\.\s*(.*?)(?:\s+-\s+Comments:\s*(.*))?$/s.exec(v.trim());
            const code = m ? m[1] : '';
            // Items 1–29 on Chicago's form are the priority (foodborne-illness risk) items.
            return { code, description: m ? m[2] : v.trim(), critical: !!code && Number(code) <= 29, comment: m && m[3] ? m[3] : '' };
          });
        return {
          // License numbers change on renewal/ownership; name + address is the stable identity.
          bizId: `${M.clean(r.dba_name)}|${M.clean(r.address)}`, name: r.aka_name && r.aka_name.length > 2 ? r.aka_name : r.dba_name,
          address: (r.address || '').trim(), city: r.city || 'Chicago', zip: r.zip || '', lat: num(r.latitude), lng: num(r.longitude),
          date: day(r.inspection_date), type: r.inspection_type || '', tier: t.tier, label: t.label,
          score: null, scoreText: null, violations,
        };
      },
    },
    {
      id: 'austin',
      label: 'Austin / Travis County, TX',
      agency: 'Austin Public Health',
      url: 'https://data.austintexas.gov/Health-and-Community-Services/Food-Establishment-Inspection-Scores/ecmv-9xxi',
      scale: 'Score out of 100, higher is better. Below 70 is failing.',
      domain: 'data.austintexas.gov',
      dataset: 'ecmv-9xxi',
      nameField: 'restaurant_name',
      dateField: 'inspection_date',
      geoField: 'georeferenct', // sic
      zipField: 'zip_code',
      hasViolations: false,
      cities: ['AUSTIN'],
      covers: (loc) => inState(loc, 'TX', 'TEXAS') &&
        (loc.city === 'AUSTIN' || (loc.lat != null && inBox(loc, 30.05, 30.65, -98.1, -97.4))),
      toRecord(r) {
        const score = num(r.score);
        const t =
          score == null ? { tier: null, label: null }
          : score >= 90 ? { tier: 'good', label: 'GOOD' }
          : score >= 70 ? { tier: 'warn', label: 'FAIR' }
          : { tier: 'bad', label: 'FAILING' };
        return {
          bizId: r.facility_id, name: r.restaurant_name, address: String(r.address || '').split(/\s{2,}|\n|,/)[0].replace(/\s+(Travis County|Austin).*$/i, ''),
          city: 'Austin', zip: r.zip_code || '', lat: num(r.lat), lng: num(r.lng), date: day(r.inspection_date),
          type: r.process_description || '', tier: t.tier, label: t.label,
          score, scoreText: score != null ? `${score} / 100` : null, violations: [],
        };
      },
    },
  ];

  RH.providers = RH.providers || [];
  for (const cfg of CONFIGS) RH.providers.push(makeProvider(cfg));
  RH.socrata = { makeProvider, likeTerms };
})(typeof globalThis !== 'undefined' ? globalThis : this);
