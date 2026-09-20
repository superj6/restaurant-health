// Fuzzy matching between restaurant names as shown in ordering apps and names
// as recorded by health departments. Pure functions; also loaded by node tests.
(function (root) {
  const RH = (root.RH = root.RH || {});

  const STOP = new Set(['THE', 'AND', 'OF', 'INC', 'LLC', 'CORP', 'CO', 'LTD', 'DBA']);
  // Low-information words, used for weighting when a provider has no corpus IDF.
  const GENERIC = new Set([
    'RESTAURANT', 'CAFE', 'GRILL', 'KITCHEN', 'BAR', 'PIZZA', 'PIZZERIA', 'HOUSE', 'FOOD', 'FOODS',
    'EXPRESS', 'CUISINE', 'BAKERY', 'COFFEE', 'TEA', 'SUSHI', 'TAQUERIA', 'MARKET', 'DELI', 'BBQ',
    'BISTRO', 'EATERY', 'MEXICAN', 'CHINESE', 'THAI', 'INDIAN', 'JAPANESE', 'VIETNAMESE', 'KOREAN',
    'ITALIAN', 'NOODLE', 'NOODLES', 'PHO', 'BURGER', 'BURGERS', 'CHICKEN', 'SANDWICHES', 'SHOP',
    'STORE', 'FRESH', 'NEW', 'GOLDEN', 'KING', 'WOK', 'GARDEN',
  ]);
  const STREET_NOISE = new Set([
    'N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'NORTH', 'SOUTH', 'EAST', 'WEST',
    'ST', 'STREET', 'AV', 'AVE', 'AVENUE', 'BL', 'BLVD', 'BOULEVARD', 'RD', 'ROAD', 'DR', 'DRIVE',
    'LN', 'LANE', 'WY', 'WAY', 'CT', 'COURT', 'PL', 'PLACE', 'PKWY', 'PARKWAY', 'PY', 'HWY', 'HIGHWAY',
    'EX', 'EXPY', 'EXPRESSWAY', 'CIR', 'CIRCLE', 'SQ', 'SQUARE', 'TER', 'TERRACE', 'STE', 'SUITE',
    'UNIT', 'FL', 'FLOOR', 'BLDG', 'SP', 'SPACE',
  ]);

  function clean(s) {
    return String(s || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toUpperCase()
      .replace(/&/g, ' AND ')
      .replace(/['’`]/g, '')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();
  }

  // Name tokens: drops stopwords and store numbers ("#1416", "1611").
  function nameTokens(s) {
    return clean(s)
      .split(' ')
      .filter((t) => t && !STOP.has(t) && !/^\d{3,}$/.test(t));
  }

  function plainTokens(s) {
    return clean(s).split(' ').filter(Boolean);
  }

  // "Chipotle (369 S Winchester Blvd)" / "Ike's - Santa Clara" -> name + location hint.
  function splitDisplayName(raw) {
    let name = String(raw || '').replace(/\s+/g, ' ').trim();
    const hints = [];
    name = name.replace(/\(([^)]*)\)/g, (_, inner) => {
      hints.push(inner);
      return ' ';
    });
    const dash = name.split(/\s+[-–—|]\s+/);
    if (dash.length > 1 && dash[0].trim().length >= 3) {
      name = dash[0];
      hints.push(dash.slice(1).join(' '));
    }
    return { name: name.replace(/\s+/g, ' ').trim(), hint: hints.join(' ') };
  }

  function parseAddress(s) {
    const street = String(s || '').split(',')[0];
    const toks = plainTokens(street);
    let num = null;
    const streetTokens = [];
    for (const t of toks) {
      const m = /^(\d+)[A-Z]?$/.exec(t);
      if (m && num === null) num = m[1];
      else if (!STREET_NOISE.has(t) && (/[A-Z]{2,}/.test(t) || /^\d+(ST|ND|RD|TH)$/.test(t))) streetTokens.push(t);
    }
    return { num, street: streetTokens };
  }

  function within1Edit(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i++;
        j++;
        continue;
      }
      if (++edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  function tokSim(a, b) {
    if (a === b) return 1;
    if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.85;
    if (a.length >= 5 && b.length >= 5 && a[0] === b[0] && within1Edit(a, b)) return 0.8;
    return 0;
  }

  function defaultWeight(t) {
    return GENERIC.has(t) ? 0.4 : 1;
  }

  function coverage(from, to, weight) {
    let total = 0;
    let hit = 0;
    for (const t of from) {
      const w = weight(t);
      let best = 0;
      for (const u of to) {
        const s = tokSim(t, u);
        if (s > best) best = s;
      }
      total += w;
      hit += w * best;
    }
    return total ? hit / total : 0;
  }

  function bigrams(s) {
    const m = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  }

  function dice(a, b) {
    if (a === b) return a ? 1 : 0;
    if (a.length < 2 || b.length < 2) return 0;
    const A = bigrams(a);
    const B = bigrams(b);
    let overlap = 0;
    for (const [g, n] of A) overlap += Math.min(n, B.get(g) || 0);
    return (2 * overlap) / (a.length - 1 + b.length - 1);
  }

  // 0..1 similarity of two token lists. F1 over weighted token coverage, with a
  // character-level fallback so "PHO HA NOI" matches "PHO HANOI".
  function nameScore(qTokens, cTokens, weight) {
    if (!qTokens.length || !cTokens.length) return 0;
    const w = weight || defaultWeight;
    const r = coverage(qTokens, cTokens, w);
    const p = coverage(cTokens, qTokens, w);
    const f1 = r && p ? (2 * r * p) / (r + p) : 0;
    const qc = qTokens.join('');
    const cc = cTokens.join('');
    const d = qc.length >= 6 && cc.length >= 6 ? dice(qc, cc) : 0;
    return Math.max(f1, d * 0.9);
  }

  function distanceMeters(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const x = (lng2 - lng1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
    const y = (lat2 - lat1) * rad;
    return Math.sqrt(x * x + y * y) * 6371000;
  }

  // Normalizes what the content script knows about the hovered restaurant.
  function buildQuery(input) {
    const split = splitDisplayName(input.name);
    const a = input.address || {};
    const hintTokens = new Set(plainTokens(`${split.hint} ${input.hint || ''}`));
    return {
      raw: input.name,
      name: split.name,
      tokens: nameTokens(split.name),
      addr: a.street ? parseAddress(a.street) : null,
      city: a.city ? clean(a.city) : null,
      state: a.state ? clean(a.state) : null,
      zip: a.zip ? String(a.zip).slice(0, 5) : null,
      lat: isFinite(parseFloat(a.lat)) ? parseFloat(a.lat) : null,
      lng: isFinite(parseFloat(a.lng)) ? parseFloat(a.lng) : null,
      hintTokens,
      home: input.home || null,
    };
  }

  // cand: {tokens, addr:{num,street}, cityTokens, lat, lng}
  function scoreCandidate(q, cand, weight) {
    const name = nameScore(q.tokens, cand.tokens, weight);
    let loc = 0;
    let dist = null;
    const hasGeo = cand.lat != null && cand.lng != null;

    if (q.lat != null && hasGeo) {
      dist = distanceMeters(q.lat, q.lng, cand.lat, cand.lng);
      if (dist <= 75) loc += 0.35;
      else if (dist <= 250) loc += 0.2;
      else if (dist <= 1000) loc += 0.05;
      else if (dist > 5000) loc -= 0.15;
    }
    const ca = cand.addr;
    if (q.addr && q.addr.num && ca && ca.num) {
      if (q.addr.num === ca.num) {
        loc += 0.25;
        if (ca.street.some((t) => q.addr.street.some((u) => tokSim(t, u) > 0))) loc += 0.1;
      } else {
        loc -= 0.1;
      }
    }
    if (q.hintTokens.size && ca) {
      if (ca.num && q.hintTokens.has(ca.num) && ca.street.some((t) => q.hintTokens.has(t))) loc += 0.3;
      if (cand.cityTokens && cand.cityTokens.length && cand.cityTokens.every((t) => q.hintTokens.has(t))) loc += 0.08;
    }
    if (q.city && cand.cityTokens && cand.cityTokens.length && q.lat == null) {
      loc += cand.cityTokens.join(' ') === q.city ? 0.08 : -0.05;
    }

    // Home proximity only breaks ties between otherwise-equal chain locations.
    let tie = 0;
    let homeDist = null;
    if (q.home && hasGeo) {
      homeDist = distanceMeters(q.home.lat, q.home.lng, cand.lat, cand.lng);
      tie = -Math.min(homeDist / 50000, 1) * 0.1;
    }
    return { name, loc, tie, total: name + loc + tie, dist, homeDist };
  }

  function accepted(s) {
    return s.name >= 0.62 || (s.name >= 0.45 && s.loc >= 0.3);
  }

  // scored: [{cand, score}] -> {matches, ambiguous, confidence} or null
  function decide(scored, max) {
    const ok = scored.filter((x) => accepted(x.score)).sort((a, b) => b.score.total - a.score.total);
    if (!ok.length) return null;
    const top = ok[0];
    const hasLoc = top.score.loc >= 0.2;
    // A peer is a rival the evidence can't separate from the top match: similar
    // name and no worse on location (home proximity alone doesn't separate them).
    const evidence = (s) => s.name + s.loc;
    const peers = ok.filter(
      (x) => x !== top && x.score.name >= top.score.name - 0.08 && evidence(x.score) >= evidence(top.score) - 0.05
    );
    const ambiguous = !hasLoc && peers.length > 0;
    let confidence = 'low';
    if (top.score.name >= 0.8 && (hasLoc || !peers.length)) confidence = 'high';
    else if (top.score.name >= 0.7 || hasLoc) confidence = 'medium';
    return {
      matches: ambiguous ? [top, ...peers].slice(0, max || 5) : [top],
      totalPeers: peers.length + 1,
      ambiguous,
      confidence,
    };
  }

  RH.match = {
    clean, nameTokens, plainTokens, splitDisplayName, parseAddress, tokSim, nameScore, dice,
    distanceMeters, buildQuery, scoreCandidate, decide, defaultWeight, GENERIC,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
