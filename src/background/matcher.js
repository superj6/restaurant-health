// Fuzzy matching between restaurants as shown in ordering apps and facilities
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
  // Different spellings of one thing, folded before comparing.
  const PHRASES = [
    [/\bKENTUCKY FRIED CHICKEN\b/g, 'KFC'],
    [/\bINTERNATIONAL HOUSE OF PANCAKES\b/g, 'IHOP'],
    [/\bBAR B (QUE|Q)\b/g, 'BBQ'],
  ];
  const SYNONYM = {
    BARBECUE: 'BBQ', BARBEQUE: 'BBQ', REST: 'RESTAURANT', RSTRNT: 'RESTAURANT', RESTUARANT: 'RESTAURANT',
    RESTAURANTE: 'RESTAURANT', MKT: 'MARKET', CAFFE: 'CAFE', TAQ: 'TAQUERIA',
  };

  const DIRECTION = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'NORTH', 'SOUTH', 'EAST', 'WEST']);
  const STREET_TYPE = new Set([
    'ST', 'STREET', 'AV', 'AVE', 'AVENUE', 'BL', 'BLVD', 'BOULEVARD', 'RD', 'ROAD', 'DR', 'DRIVE',
    'LN', 'LANE', 'WY', 'WAY', 'CT', 'COURT', 'PL', 'PLACE', 'PKWY', 'PARKWAY', 'PY', 'HWY', 'HIGHWAY',
    'EX', 'EXPY', 'EXPRESSWAY', 'CIR', 'CIRCLE', 'CL', 'SQ', 'SQUARE', 'TER', 'TERRACE', 'PLZ', 'PLAZA',
  ]);
  const UNIT = new Set(['STE', 'SUITE', 'UNIT', 'FL', 'FLOOR', 'BLDG', 'BUILDING', 'SP', 'SPC', 'SPACE', 'RM', 'ROOM', 'APT']);
  const ORDINAL = {
    FIRST: '1', SECOND: '2', THIRD: '3', FOURTH: '4', FIFTH: '5', SIXTH: '6', SEVENTH: '7',
    EIGHTH: '8', NINTH: '9', TENTH: '10', ELEVENTH: '11', TWELFTH: '12',
  };

  const PLACED_NAME = 0.45; // enough name similarity when the address already agrees
  const BRAND_NAME = 0.3; // ...or this much, if the name's most distinctive word is shared
  const PLAIN_NAME = 0.62; // ...and when it's all there is to go on
  const LOOKALIKE_NAME = 0.75; // ...without the brand word: "PHO HANOI" for "PHO HA NOI", not "EL ABUELO" for "LA ESPUELA"

  function clean(s) {
    return String(s || '')
      .replace(/[™®©℠]/g, '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/&/g, ' AND ')
      .replace(/['’‘`´ʼ]/g, '')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();
  }

  function plainTokens(s) {
    return clean(s).split(' ').filter(Boolean);
  }

  const isStoreNumber = (t) => /^\d{3,}[A-Z]?$/.test(t);

  // Name tokens: drops stopwords and store numbers ("#1416", "1611") unless
  // that would leave nothing to compare.
  function nameTokens(s) {
    let c = clean(s);
    for (const [re, to] of PHRASES) c = c.replace(re, to);
    const all = c.split(' ').filter(Boolean).map((t) => SYNONYM[t] || t);
    const words = all.filter((t) => !STOP.has(t));
    const named = words.filter((t) => !isStoreNumber(t));
    return named.length ? named : words.length ? words : all;
  }

  // Numbers that are part of the name ("Pho 909"), as opposed to "#1416".
  function nameNumbers(s) {
    return plainTokens(String(s || '').replace(/#\s*\w+/g, ' ')).filter((t) => /^\d{3,}$/.test(t));
  }

  // "Chipotle (369 S Winchester Blvd)" / "Ike's - Santa Clara" -> name + location hint.
  function splitDisplayName(raw) {
    let name = String(raw || '').replace(/\s+/g, ' ').trim();
    const hints = [];
    name = name.replace(/[([]([^)\]]*)[)\]]/g, (_, inner) => {
      hints.push(inner);
      return ' ';
    });
    const parts = name.split(/\s+[-–—|•·@]\s+/);
    if (parts.length > 1 && parts[0].trim().length >= 3) {
      name = parts[0];
      hints.push(parts.slice(1).join(' '));
    }
    return { name: name.replace(/\s+/g, ' ').trim(), hint: hints.join(' ').trim() };
  }

  // The names a facility might go by: "KFC/A&W", "X INC DBA Y", "SMART & FINAL #829 - GROCERY".
  function nameVariants(raw) {
    const s = String(raw || '');
    const out = [];
    const seen = new Set();
    const add = (text, k) => {
      const tokens = nameTokens(text);
      const key = tokens.join(' ');
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({ tokens, k });
    };
    add(s, 1);
    // "LOPEZ TAQUERIA #6", "LOPEZ TAQUERIA 3": branch numbers the sign doesn't show.
    const unnumbered = (t) => t.replace(/#\s*\d+\b/g, ' ').replace(/([A-Za-z.')])\s+\d{1,2}\s*$/, '$1');
    add(unnumbered(s), 0.99);
    const named = (t) => nameTokens(t).some((x) => !GENERIC.has(x) && x.length > 1);
    const paren = /\(([^)]*)\)?/.exec(s);
    const outside = s.replace(/\([^)]*\)?/g, ' ');
    if (paren) {
      add(outside, 0.98);
      if (nameTokens(paren[1]).length >= 2 && named(paren[1])) add(paren[1], 0.95);
    }
    for (const part of outside.split(/\s*\/\s*|\bD\s*\/?\s*B\s*\/?\s*A\b/i)) if (named(part)) add(unnumbered(part), 0.97);
    const head = outside.split(/\s+[-–—@]\s+|\s*@\s*/)[0];
    if (named(head)) add(unnumbered(head), 0.97);
    return out;
  }

  // -> {num, street}: the house number, and the words that identify the street.
  function parseAddress(s) {
    // Queens-style "37-15" is one house number, however it's punctuated.
    const line = String(s || '').split(',')[0].replace(/^\s*(\d{2,3})-(\d{2})\b/, '$1$2').replace(/#.*$/, '');
    const toks = plainTokens(line);
    let num = null;
    const street = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      const m = /^(\d+)[A-Z]?$/.exec(t);
      if (m && num === null && !street.length) {
        num = String(Number(m[1]));
        continue;
      }
      if (UNIT.has(t) && (street.length || num !== null)) break;
      const nth = ORDINAL[t] || (/^(\d+)(ST|ND|RD|TH)$/.exec(t) || [])[1];
      if (nth) street.push(nth);
      else if (m) {
        // "3 AVENUE" names a street; a number after the street is a unit.
        const next = toks[i + 1];
        if (!street.length && next && (STREET_TYPE.has(next) || /^(ST|ND|RD|TH)$/.test(next))) street.push(String(Number(m[1])));
      } else if (!DIRECTION.has(t) && !STREET_TYPE.has(t) && t !== 'THE' && t.length >= 2) street.push(t);
    }
    return { num, street };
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

  // Do two lists of street words name the same street? null when either is unknown.
  function sameStreet(a, b) {
    if (!a.length || !b.length) return null;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.filter((t) => long.some((u) => tokSim(t, u) > 0)).length / short.length > 0.6;
  }

  function sameCity(a, b) {
    return a === b || (a.length >= 6 && b.length >= 6 && dice(a, b) >= 0.8);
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

  const gramCache = new Map();
  function bigrams(s) {
    let m = gramCache.get(s);
    if (m) return m;
    m = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    if (gramCache.size > 40000) gramCache.clear();
    gramCache.set(s, m);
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
    const p = r ? coverage(cTokens, qTokens, w) : 0;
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

  const endsWith = (list, tail) =>
    tail.length > 0 && list.length >= tail.length && tail.every((t, i) => list[list.length - tail.length + i] === t);
  const contains = (list, part) => {
    for (let i = 0; i + part.length <= list.length; i++) if (part.every((t, j) => list[i + j] === t)) return true;
    return false;
  };

  // Longest of `cities` (an iterable of cleaned names) that the display name's
  // hint mentions, or that the URL words or display name end with.
  function findCity(q, cities) {
    let best = null;
    for (const c of cities) {
      if (best && c.length <= best.length) continue;
      const t = c.split(' ');
      if (contains(q.nameHint, t) || endsWith(q.slug, t) || (q.display.length > t.length && endsWith(q.display, t))) best = c;
    }
    return best;
  }

  const finite = (v) => (v != null && v !== '' && isFinite(Number(v)) ? Number(v) : null);

  // Normalizes what the content script knows about the hovered restaurant.
  function buildQuery(input) {
    const split = splitDisplayName(input.name);
    const a = input.address || {};
    const slug = plainTokens(input.hint);
    const display = plainTokens(split.name);
    let tokens = nameTokens(split.name);
    // Names in other scripts ("老四川") clean down to nothing; the URL still has words.
    if (!tokens.length) tokens = nameTokens(input.hint);

    const variants = [{ tokens, k: 1 }];
    if (split.hint) variants.push({ tokens: nameTokens(input.name), k: 0.97 });
    // What the URL says beyond the name: normally the city, sometimes a street.
    const nameWords = new Set(display);
    const extra = slug.filter((t) => !nameWords.has(t));

    return {
      raw: input.name,
      name: split.name || String(input.hint || '').trim(),
      tokens,
      variants,
      nums: nameNumbers(split.name),
      display,
      slug,
      extra,
      nameHint: plainTokens(split.hint),
      hintTokens: new Set([...plainTokens(split.hint), ...slug]),
      hintHasCity: !!input.hintHasCity,
      hintCity: null, // filled in once the region is known (see background.js)
      regionDoubt: null,
      addr: a.street ? parseAddress(a.street) : null,
      city: a.city ? clean(a.city) : null,
      state: a.state ? clean(a.state) : null,
      zip: /\d{5}/.test(a.zip || '') ? String(a.zip).match(/\d{5}/)[0] : null,
      lat: finite(a.lat),
      lng: finite(a.lng),
      home: input.home || null,
    };
  }

  // Adds the derived fields scoring needs to a facility {name, address, city, ...}.
  function prepare(f) {
    const cityTokens = plainTokens(f.city);
    return {
      ...f,
      tokens: nameTokens(f.name),
      variants: nameVariants(f.name),
      nums: nameNumbers(f.name),
      addr: parseAddress(f.address),
      cityTokens,
      cityName: cityTokens.join(' '),
    };
  }

  function bestNameScore(q, cand, weight) {
    let best = 0;
    for (const qv of q.variants) {
      for (const cv of cand.variants) {
        const s = nameScore(qv.tokens, cv.tokens, weight) * qv.k * cv.k;
        if (s > best) best = s;
        // "Rangoon Ruby Palo Alto" vs "RANGOON RUBY": a trailing city isn't part of the name.
        const city = cand.cityTokens;
        if (s < 1 && city.length) {
          const qt = qv.tokens.length > city.length && endsWith(qv.tokens, city) ? qv.tokens.slice(0, -city.length) : null;
          const ct = cv.tokens.length > city.length && endsWith(cv.tokens, city) ? cv.tokens.slice(0, -city.length) : null;
          if (qt || ct) best = Math.max(best, nameScore(qt || qv.tokens, ct || cv.tokens, weight) * qv.k * cv.k * 0.99);
        }
      }
    }
    if (q.nums.length && best) {
      if (q.nums.some((n) => cand.nums.includes(n))) best = Math.min(1, best + 0.05);
      else if (!cand.nums.length) best *= 0.85;
      else best *= q.tokens.every((t) => GENERIC.has(t)) ? 0.5 : 0.75; // "Pho 909" is not "PHO 111"
    }
    return Math.max(0, best);
  }

  // Is the brand word ("IKES", not "SANDWICHES") in the record too? Brands lead
  // the name, so take the first of its distinctive words.
  function sharesBrand(q, cand, weight) {
    const w = weight || defaultWeight;
    const bar = 0.75 * Math.max(...q.tokens.map(w));
    const key = q.tokens.find((t) => w(t) >= bar);
    return !!key && !GENERIC.has(key) && cand.variants.some((v) => v.tokens.some((t) => tokSim(key, t) > 0));
  }

  // cand: a prepare()d facility.
  // placed: the evidence puts the restaurant at this facility's address.
  // contradicted: the restaurant's own address says it is somewhere else.
  function scoreCandidate(q, cand, weight) {
    const name = bestNameScore(q, cand, weight);
    const brand = name >= BRAND_NAME && sharesBrand(q, cand, weight);
    let loc = 0;
    let dist = null;
    let placed = false;
    let contradicted = false;
    let atAddress = false;
    const hasGeo = cand.lat != null && cand.lng != null;
    const ca = cand.addr;

    if (q.lat != null && hasGeo) {
      dist = distanceMeters(q.lat, q.lng, cand.lat, cand.lng);
      if (dist <= 60) loc += 0.3;
      else if (dist <= 150) loc += 0.2;
      else if (dist <= 400) loc += 0.05;
      else loc -= dist > 5000 ? 0.2 : 0.1;
    }

    const wantCity = q.city || q.hintCity;
    const cityKnown = !!wantCity && !!cand.cityName;
    const inCity = cityKnown && sameCity(wantCity, cand.cityName);

    let street = null;
    let sameNum = null;
    if (q.addr && ca) {
      street = sameStreet(q.addr.street, ca.street);
      sameNum = q.addr.num && ca.num ? q.addr.num === ca.num : null;
      if (sameNum && street !== false) {
        // "123 Main St" exists in more than one city.
        const elsewhere = dist != null ? dist > 3000 : cityKnown && !inCity && !(q.zip && cand.zip && cand.zip.startsWith(q.zip));
        atAddress = !elsewhere;
        loc += atAddress ? (street ? 0.4 : 0.25) : -0.2;
      } else if (sameNum === false) loc -= street ? 0.05 : 0.15;
    }
    if (dist != null) {
      placed = atAddress || dist <= 100;
      contradicted = !placed && (dist > 800 || (dist > 300 && !street));
    } else if (q.addr && q.addr.num && ca && ca.num) {
      placed = atAddress;
      const nextDoor = street && Math.abs(Number(q.addr.num) - Number(ca.num)) <= 20;
      contradicted = !placed && !nextDoor;
    }

    // Location written into the name or URL: "(369 S Winchester Blvd)", "(Story Rd)".
    if (!placed && !contradicted && ca && ca.street.length) {
      const mentioned = (words) => ca.street.filter((t) => words.has(t)).length / ca.street.length > 0.6;
      const hinted = parseAddress(q.nameHint.join(' '));
      // "- Santa Clara" means the city, not Santa Clara St in San Jose.
      const cityHint = [q.hintCity, cand.cityName].includes(q.nameHint.join(' '));
      if (ca.num && q.hintTokens.has(ca.num) && mentioned(q.hintTokens)) {
        loc += 0.35;
        placed = true;
      } else if (q.nameHint.length && !cityHint && !(hinted.num && ca.num && hinted.num !== ca.num) && mentioned(new Set(hinted.street))) {
        loc += 0.15;
      }
    }

    if (cityKnown && !atAddress) loc += inCity ? 0.12 : -0.08;

    // Home proximity only breaks ties between otherwise-equal chain locations.
    let tie = 0;
    let homeDist = null;
    if (q.home && hasGeo) {
      homeDist = distanceMeters(q.home.lat, q.home.lng, cand.lat, cand.lng);
      tie = -Math.min(homeDist / 50000, 1) * 0.1;
    }
    return { name, brand, loc, tie, total: name + loc + tie, dist, homeDist, placed, contradicted, atAddress, inCity };
  }

  function accepted(s) {
    return !s.contradicted && (s.name >= (s.brand ? PLAIN_NAME : LOOKALIKE_NAME) || (s.placed && (s.brand || s.name >= PLACED_NAME)));
  }

  const placeKey = (c) => (c.addr && c.addr.num ? `${c.addr.num} ${c.addr.street.join(' ')}|${c.cityName}` : `id:${c.id}`);

  // Departments keep several records for one restaurant (a new permit after a
  // change of owner, a bakery counter). Keep the best-named, then most recently
  // inspected, record at each address.
  function onePerAddress(sorted) {
    const byPlace = new Map();
    for (const x of sorted) {
      const key = placeKey(x.cand);
      const prev = byPlace.get(key);
      if (!prev) byPlace.set(key, x);
      else if (x.score.name >= prev.score.name - 0.04 && String(x.cand.last || '') > String(prev.cand.last || '')) byPlace.set(key, x);
    }
    return [...byPlace.values()].sort((a, b) => b.score.total - a.score.total);
  }

  // scored: [{cand, score}] -> {matches, ambiguous, confidence, verified}, or
  // {matches: [], elsewhere} when the name exists but only at other addresses.
  function decide(scored, q, max) {
    const limit = max || 5;
    const byTotal = (a, b) => b.score.total - a.score.total;
    const ok = onePerAddress(scored.filter((x) => accepted(x.score)).sort(byTotal));

    if (!ok.length) {
      // Right address, unfamiliar name: a delivery-only brand, or a legal name
      // nothing like the sign. Report who is registered there, not a rating.
      const there = scored.filter((x) => x.score.atAddress).sort((a, b) => b.score.name - a.score.name);
      if (there.length && there.length <= 6) {
        return { matches: there.slice(0, limit), totalPeers: there.length, ambiguous: true, byAddress: true, confidence: 'low', verified: true };
      }
      const elsewhere = scored.filter((x) => x.score.contradicted && x.score.name >= 0.8).length;
      return elsewhere ? { matches: [], elsewhere } : null;
    }

    const top = ok[0];
    const { placed, name, brand, inCity } = top.score;
    // A peer is a rival the evidence can't separate from the top match: similar
    // name and no worse on location (home proximity alone doesn't separate them).
    const evidence = (s) => s.name + s.loc;
    let peers = ok.filter(
      (x) => x !== top && x.score.name >= name - 0.08 && evidence(x.score) >= evidence(top.score) - 0.05
    );
    let local = null;
    // The URL names a city where nothing passed: a looser match there is a real contender.
    if (!placed && !inCity && q && (q.hintCity || q.city)) {
      local = scored.filter((x) => x.score.inCity && !x.score.contradicted && x.score.brand).sort(byTotal)[0];
      if (local) peers = [local, ...peers.filter((x) => x !== local)];
    }
    const ambiguous = !placed && peers.length > 0;
    const doubt = !!(q && q.regionDoubt);
    let confidence = 'low';
    if (placed) confidence = name >= PLAIN_NAME ? 'high' : 'medium';
    else if (ambiguous) confidence = name >= 0.7 ? 'medium' : 'low';
    else if (name >= 0.9 && !doubt) confidence = 'high';
    else if (name >= 0.75 || brand) confidence = 'medium';
    if (confidence === 'high' && !placed && q && (q.hintCity || q.city) && !inCity) confidence = 'medium';

    return {
      matches: ambiguous ? (local ? [local, top, ...peers.slice(1)] : [top, ...peers]).slice(0, limit) : [top],
      totalPeers: peers.length + 1,
      ambiguous,
      confidence,
      verified: placed || (inCity && !ambiguous && name >= 0.9),
    };
  }

  RH.match = {
    clean, nameTokens, nameVariants, plainTokens, splitDisplayName, parseAddress, sameStreet, sameCity, tokSim,
    nameScore, dice, distanceMeters, findCity, buildQuery, prepare, scoreCandidate, decide, defaultWeight, GENERIC,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
