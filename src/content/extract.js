// Reads a restaurant's name and address out of whatever a page happens to
// provide. No DOM access here (content.js passes in strings), so it can be
// tested in node.
(function (root) {
  const RH = (root.RH = root.RH || {});

  const tidy = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const fold = (s) =>
    tidy(s).replace(/[™®©℠]/g, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/['’‘`´ʼ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const foldTokens = (s) => fold(s).split(' ').filter((t) => t && t !== 'and' && t !== 'the');

  // ---------- names ----------

  // Whole strings that are card furniture rather than a name.
  const BADGE = /^(sponsored|ad|new|promoted|dash ?pass|top offers?|popular|closed|open( now)?|pick ?up|delivery|featured|save|saved|free|free delivery|new on doordash|local favou?rite|most liked|trending|unavailable|too far|currently closed|schedule|pre-?order|see (more|all|menu)|order (now|again)|view (store|menu)|add to favou?rites|favou?rite)$/i;
  const FURNITURE = [
    /^\$|^#\d|^[\d.,k+\s()★•·-]+$/i,
    /\d\s*(min|mins|minutes|mi|miles|km)\b/i,
    /^\d+(\.\d+)?\s*(\(|★|stars?\b)/i,
    /delivery fee|service fee|% off|\bratings?\b|\breviews?\b/i,
    /^(save|spend|buy|get|free|up to|earn|extra)\b.*(\$|\d|free|\boff\b)/i,
    /^(opens?|closes?|closing|closed|pre-?order|available|order)\b.*(\d|soon|today|tomorrow|until)/i,
  ];

  function plausibleName(s) {
    return s.length >= 2 && s.length <= 80 && /[^\d\s\p{P}\p{S}]/u.test(s) && !BADGE.test(s) && !FURNITURE.some((re) => re.test(s));
  }

  // 0..1: how well a piece of text agrees with the words in the store's URL.
  function slugAgreement(text, slugWords) {
    const a = foldTokens(text);
    const b = foldTokens(slugWords);
    if (!a.length || !b.length) return 0;
    const hit = (t, list) => list.some((u) => t === u || (t.length >= 4 && u.length >= 4 && (t.startsWith(u) || u.startsWith(t))));
    const p = a.filter((t) => hit(t, b)).length / a.length;
    const r = b.filter((t) => hit(t, a)).length / b.length;
    return p && r ? 0.5 * p + 0.5 * r : 0;
  }

  const SOURCE_WEIGHT = { selector: 0.5, heading: 0.35, label: 0.2, text: 0.15, save: 0.15, alt: 0.1 };

  // Which kinds of source give each name: fold(name) -> Set of sources.
  function sourcesByName(candidates) {
    const by = new Map();
    for (const c of candidates) {
      const key = fold(c.text) || tidy(c.text);
      if (!by.has(key)) by.set(key, new Set());
      by.get(key).add(c.source);
    }
    return by;
  }

  // candidates: [{text, source}] in document order. Text that agrees with the
  // URL, or that the card repeats (as its label, photo description, "Save X"
  // button), wins, so a promo line or a dish can't pass for the restaurant.
  function pickName(candidates, slugWords) {
    const sources = sourcesByName(candidates);
    let best = null;
    candidates.forEach((c, i) => {
      const text = tidy(c.text);
      if (!text) return;
      const agree = slugAgreement(text, slugWords);
      if (!plausibleName(text)) return;
      const score = (SOURCE_WEIGHT[c.source] || 0) + 1.2 * agree +
        0.5 * (sources.get(fold(text) || text).size - 1) - Math.min(i, 30) * 0.003;
      if (!best || score > best.score) best = { text, score };
    });
    return best ? best.text : null;
  }

  // Names that visible text and an accessibility label both give.
  function confirmedNames(candidates) {
    const names = new Map();
    const sources = sourcesByName(candidates);
    for (const c of candidates) {
      const key = fold(c.text) || tidy(c.text);
      if (c.source === 'text' && sources.get(key).size > 1 && plausibleName(tidy(c.text))) names.set(key, tidy(c.text));
    }
    return [...names.values()];
  }

  // "Save Lopez Taqueria" -> "Lopez Taqueria"
  function savedName(label) {
    const m = /^(?:un)?(?:save|favou?rite|remove|add)\s+(.+?)(?:\s+(?:to|from)\s+(?:your\s+)?(?:saved|favou?rites|list).*)?$/i.exec(tidy(label));
    return m ? m[1] : null;
  }

  function sameName(a, b) {
    const x = foldTokens(a);
    const y = foldTokens(b);
    if (!x.length || !y.length) return tidy(a) !== '' && tidy(a) === tidy(b);
    if (x.join('') === y.join('')) return true;
    const shared = x.filter((t) => y.includes(t)).length;
    return shared / Math.min(x.length, y.length) >= 0.75 && (shared / Math.max(x.length, y.length) >= 0.4 || x[0] === y[0]);
  }

  // ---------- addresses ----------

  const STATE_ZIP = /^([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\.?\s+(\d{5})(?:-\d{4})?$/;

  // "1795 Hillsdale Ave, Ste 70, San Jose, CA 95124, USA"
  function parseUsAddress(s) {
    const parts = tidy(s).split(/\s*,\s*/).filter(Boolean);
    if (!parts.length) return null;
    for (let i = parts.length - 1; i >= 1; i--) {
      let m = STATE_ZIP.exec(parts[i]);
      let cityAt = i - 1;
      if (!m && /^\d{5}(-\d{4})?$/.test(parts[i]) && i >= 2 && /^[A-Z]{2}$/.test(parts[i - 1])) {
        m = [null, parts[i - 1], parts[i].slice(0, 5)];
        cityAt = i - 2;
      }
      if (m && cityAt >= 1) return { street: parts[0], city: parts[cityAt], state: m[1], zip: m[2] };
    }
    return /^\d+\S*\s+\S/.test(parts[0]) ? { street: parts[0], city: '', state: '', zip: '' } : null;
  }

  const first = (o, keys) => {
    for (const k of keys) {
      const v = o[k];
      if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return tidy(v);
    }
    return '';
  };
  const coord = (v, max) => {
    const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
    return isFinite(n) && n !== 0 && Math.abs(n) <= max ? n : null;
  };

  // The address held directly by one JSON object, whatever the keys are called.
  function readAddress(o) {
    let a = {
      street: first(o, ['streetAddress', 'street', 'street1', 'addressLine1', 'line1']),
      city: first(o, ['addressLocality', 'city']),
      state: first(o, ['addressRegion', 'state', 'region']),
      zip: first(o, ['postalCode', 'zipCode', 'zip', 'zipcode']).slice(0, 5),
    };
    const whole = parseUsAddress(first(o, ['printableAddress', 'displayAddress', 'formattedAddress', 'fullAddress', 'address', 'streetAddress']));
    if (whole && (!a.street || !a.city)) {
      a = { street: whole.street, city: a.city || whole.city, state: a.state || whole.state, zip: a.zip || whole.zip };
    }
    const lat = coord(o.latitude != null ? o.latitude : o.lat, 90);
    const lng = coord(o.longitude != null ? o.longitude : o.lng != null ? o.lng : o.lon, 180);
    const geo = lat != null && lng != null ? { lat, lng } : { lat: null, lng: null };
    return a.street || geo.lat != null ? { ...a, ...geo } : null;
  }

  const STORE_TYPE = /Restaurant|FoodEstablishment|LocalBusiness|Bakery|Cafe|CoffeeShop|FastFood|BarOrPub|IceCream|Store$/i;
  // Pages also embed the *customer's* address. It must never be mistaken for the restaurant's.
  const CUSTOMER_KEY = /consumer|customer|drop_?off|delivery_?address|deliver_?to|\buser|profile|default_?address|shipping|billing/i;

  const NAME_KEYS = ['name', 'storeName', 'businessName', 'title', 'displayName'];

  // Does this object describe the wanted store? yes: >0, no: -1, can't say: 0
  function identity(o, want) {
    if (want.id) {
      const sid = o.storeId != null ? o.storeId : o.store_id;
      if (String(o.id) === want.id || String(sid) === want.id) return 3;
      for (const k of ['url', '@id', 'href', 'canonicalUrl']) {
        if (typeof o[k] === 'string' && new RegExp(`/store/(?:[^/?#]*-)?${want.id.replace(/\W/g, '\\$&')}(?:[/?#]|$)`).test(o[k])) return 3;
      }
      if (sid != null && typeof sid !== 'object') return -1;
    }
    const name = first(o, NAME_KEYS);
    if (name) return want.name && sameName(name, want.name) ? 2 : -1;
    return STORE_TYPE.test(String(o['@type'] || '')) ? 1 : 0;
  }

  // Finds the store's address anywhere in a set of parsed JSON blobs. An address
  // only counts if it, or something closely enclosing it, is identifiably the store.
  function findStoreAddress(roots, want) {
    let best = null;
    let bestGeo = null;
    let budget = 300000;

    function judge(chain) {
      // chain: [{obj, key}], outermost first; the last entry holds the address.
      for (let i = chain.length - 1, up = 0; i >= 0 && up <= 4; i--, up++) {
        if (CUSTOMER_KEY.test(chain[i].key) || CUSTOMER_KEY.test(String(chain[i].obj.__typename || ''))) return { who: 0 };
        const who = identity(chain[i].obj, want);
        if (who > 0) return { who, name: first(chain[i].obj, NAME_KEYS) };
        if (who < 0) return { who: 0 };
      }
      return { who: 0 };
    }

    function visit(node, key, chain, depth) {
      if (budget-- <= 0 || depth > 60) return;
      if (typeof node === 'string') {
        // State is often serialized a second time inside a JSON string.
        if (node.length > 40 && /^\s*[[{]/.test(node)) {
          let inner;
          try {
            inner = JSON.parse(node);
          } catch (e) {
            return;
          }
          visit(inner, key, chain, depth + 1);
        }
        return;
      }
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const v of node) visit(v, key, chain, depth + 1);
        return;
      }
      const here = [...chain.slice(-6), { obj: node, key }];
      const a = readAddress(node);
      if (a) {
        const { who, name } = judge(here);
        const score = who && who + (a.street ? 0.4 : 0) + (a.city || a.zip ? 0.3 : 0) + (a.lat != null ? 0.2 : 0);
        if (who && a.street && (!best || score > best.score)) best = { a: { ...a, name }, score, who };
        if (who && a.lat != null && (!bestGeo || who > bestGeo.who)) bestGeo = { a: { ...a, name }, who };
      }
      for (const k of Object.keys(node)) visit(node[k], k, here, depth + 1);
    }

    for (const r of roots) visit(r, '', [], 0);
    if (!best) return bestGeo ? { ...bestGeo.a } : null;
    const out = { ...best.a };
    if (out.lat == null && bestGeo && bestGeo.who >= best.who) {
      out.lat = bestGeo.a.lat;
      out.lng = bestGeo.a.lng;
    }
    return out;
  }

  // Last resort: an FAQ answer such as "X is located at 1 Main St, City, CA 95000."
  function findFaqAddress(roots, want) {
    const re = /(\d+[^,<>"]{3,60}(?:,\s*[^,<>"\d]{0,8}\d[^,<>"]{0,8})?,\s*[A-Z][A-Za-z .'-]{1,30},\s*[A-Z]{2}\s+\d{5})/;
    let found = null;
    const visit = (node, inFaq) => {
      if (found || !node) return;
      if (typeof node === 'string') {
        const m = inFaq && want.name && fold(node).includes(fold(want.name)) && re.exec(node);
        if (m) found = parseUsAddress(m[1]);
      } else if (typeof node === 'object') {
        const faq = inFaq || /FAQPage|Question|Answer/.test(String(node['@type'] || ''));
        for (const v of Object.values(node)) visit(v, faq);
      }
    };
    for (const r of roots) visit(r, false);
    return found && { ...found, lat: null, lng: null };
  }

  // ---------- embedded page data ----------

  // Joins the string chunks of every self.__next_f.push([1,"..."]) call.
  function flightText(scripts) {
    let out = '';
    const open = /self\.__next_f\.push\(\s*\[\s*1\s*,\s*"/g;
    for (const text of scripts) {
      open.lastIndex = 0;
      for (let m = open.exec(text); m; m = open.exec(text)) {
        const start = open.lastIndex - 1;
        let end = start + 1;
        while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
        try {
          out += JSON.parse(text.slice(start, end + 1));
        } catch (e) {
          // skip a chunk we can't read; the rows in the others still parse
        }
        open.lastIndex = end + 1;
      }
    }
    return out;
  }

  // Next.js streams rows of `<hex id>:<json>\n`, plus `<hex id>:T<hex bytes>,<text>`.
  function parseFlight(text) {
    const rows = [];
    const head = /([0-9a-f]+):(T([0-9a-f]+),)?/y;
    let at = 0;
    while (at < text.length) {
      head.lastIndex = at;
      const m = head.exec(text);
      if (!m) {
        const nl = text.indexOf('\n', at);
        if (nl < 0) break;
        at = nl + 1;
        continue;
      }
      let end;
      if (m[2]) {
        let bytes = parseInt(m[3], 16);
        end = head.lastIndex;
        while (bytes > 0 && end < text.length) {
          const cp = text.codePointAt(end);
          bytes -= cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
          end += cp > 0xffff ? 2 : 1;
        }
        rows.push(text.slice(head.lastIndex, end));
        at = text[end] === '\n' ? end + 1 : end;
        continue;
      }
      end = text.indexOf('\n', at);
      if (end < 0) end = text.length;
      const body = text.slice(head.lastIndex, end).replace(/^[A-Z]+(?=[[{"])/, '');
      if (/^[[{"]/.test(body)) {
        try {
          rows.push(JSON.parse(body));
        } catch (e) {
          // not JSON; ignore
        }
      }
      at = end + 1;
    }
    return rows;
  }

  function parseAll(texts) {
    const out = [];
    for (const t of texts) {
      try {
        out.push(JSON.parse(t));
      } catch (e) {
        // malformed block; ignore
      }
    }
    return out;
  }

  // page: {jsonLd: [text], json: [text], scripts: [text]}, want: {id, name}
  function addressFromPage(page, want) {
    const ld = parseAll(page.jsonLd || []);
    const fromLd = findStoreAddress(ld, want);
    if (fromLd && fromLd.street && fromLd.lat != null) return fromLd;
    const data = [...parseAll(page.json || []), ...parseFlight(flightText(page.scripts || []))];
    const fromData = findStoreAddress(data, want);
    if (fromLd && fromLd.street) {
      return fromData && fromData.lat != null ? { ...fromLd, lat: fromData.lat, lng: fromData.lng } : fromLd;
    }
    if (fromData && fromData.street) return fromData;
    // JSON-LD can itself be streamed, in which case it only shows up in the flight rows.
    const faq = findFaqAddress([...ld, ...data], want);
    const geo = fromData || fromLd;
    return faq ? { ...faq, lat: geo ? geo.lat : null, lng: geo ? geo.lng : null } : geo;
  }

  // ---------- framework state ----------

  const STORE_REF = [
    /(?<!search\/)\bstore\/(?:[^/?#"\s]*-)?(\d{2,})(?=[/?#"&\s]|$)/g, // "store/49234/?..."
    /"?store_?id"?\s*:\s*"?(\d{2,})/gi, // JSON inside a string
  ];

  // The one store id mentioned in a component's props; null if none, or
  // 'many' if there are several (or too much to look through to be sure).
  function storeIdIn(props) {
    const ids = new Set();
    const seen = new Set();
    let budget = 3000;
    const visit = (v, key, depth) => {
      if (ids.size > 1 || budget <= 0) return;
      budget--;
      if (typeof v === 'string' || typeof v === 'number') {
        if (/^store_?id$/i.test(key) && /^\d{2,}$/.test(String(v))) ids.add(String(v));
        else if (typeof v === 'string' && v.length > 7 && v.length < 20000) {
          const text = v.replace(/\\+/g, '');
          for (const re of STORE_REF) for (const m of text.matchAll(re)) ids.add(m[1]);
        }
        return;
      }
      if (!v || typeof v !== 'object' || depth > 9 || seen.has(v) || v.nodeType) return;
      seen.add(v);
      for (const k of Object.keys(v)) if (k !== '_owner' && k !== 'ref' && k !== '_store') visit(v[k], Array.isArray(v) ? key : k, depth + 1);
    };
    visit(props, '', 0);
    return ids.size > 1 || budget <= 0 ? 'many' : ids.size ? [...ids][0] : null;
  }

  // Climbs from a React fiber towards the root, to the first component that
  // knows which store it is showing. Stops at anything holding several.
  function storeIdFromFiber(fiber) {
    for (let f = fiber, i = 0; f && i < 40; f = f.return, i++) {
      const id = f.memoizedProps && typeof f.memoizedProps === 'object' ? storeIdIn(f.memoizedProps) : null;
      if (id) return id === 'many' ? null : id;
    }
    return null;
  }

  RH.extract = {
    tidy, plausibleName, slugAgreement, pickName, confirmedNames, savedName, sameName, storeIdFromFiber,
    parseUsAddress, findStoreAddress, flightText, parseFlight, addressFromPage,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
