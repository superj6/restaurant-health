// Watches for the pointer resting on a restaurant (a store link/card, or the
// title of a store page), asks the background script for its inspection
// record, and shows it in a tooltip.
(function () {
  const site = RH.siteFor(location.hostname);
  if (!site) return;

  const X = RH.extract;
  const HIDE_DELAY = 180;
  const PAGE_FETCH_TIMEOUT = 6000;
  const FETCH_COOLDOWN = 10 * 60 * 1000; // after the site refuses a background request
  const MISS_TTL = 60 * 1000;
  const MAX_CLIMB = 6;

  let settings = { hoverDelay: 400, fetchStorePage: true };
  let current = null; // {key, card, href}
  let showTimer = null;
  let hideTimer = null;
  let watchTimer = null;
  let requestSeq = 0;
  let pinned = false;
  let noFetchUntil = 0;
  const addressCache = new Map(); // store id -> {address, until}

  browser.runtime.sendMessage({ type: 'getSettings' }).then((s) => s && !s.error && (settings = s), () => {});
  browser.storage.onChanged.addListener((changes) => {
    if (changes.settings) settings = { ...settings, ...changes.settings.newValue };
  });

  // ---------- finding the restaurant under the pointer ----------
  // Nothing here is cached per element: these are React apps that reuse the same
  // nodes for different restaurants.

  const pageStore = () => RH.parseStoreUrl(site, location.href);

  // The store a link stands for, or null for non-store links and menu items.
  function storeOf(a) {
    const s = a && RH.parseStoreUrl(site, a.getAttribute('href'), location.href);
    return s && !s.sub ? s : null;
  }

  // Distinct stores linked from inside el (stops at two; that's all we ask).
  // Keyed by store id, since one card may link the same store by several URLs.
  function storesIn(el) {
    const found = new Map();
    for (const a of el.querySelectorAll('a[href]')) {
      const store = storeOf(a);
      if (!store) continue;
      const prev = found.get(store.id);
      if (!prev) found.set(store.id, { anchor: a, store });
      else if (!prev.store.words && store.words) prev.store = store;
      if (found.size > 1) break;
    }
    return found;
  }

  // The card is the largest nearby ancestor that still holds only this one store.
  function cardRoot(anchor, id) {
    const known = site.cardSelector && anchor.closest(site.cardSelector);
    if (known && storesIn(known).size <= 1) return known;
    let card = anchor;
    for (let i = 0; i < MAX_CLIMB && card.parentElement && card.parentElement !== document.body; i++) {
      const stores = storesIn(card.parentElement);
      if (stores.size !== 1 || !stores.has(id) || card.parentElement.matches('main, [role="main"], section, ul, ol')) break;
      card = card.parentElement;
    }
    return card;
  }

  function headerOf(el) {
    for (const sel of site.headerSelectors) {
      const h = el.closest(sel);
      if (h) return h;
    }
    const h1 = el.closest('h1');
    // An open menu item can bring its own h1, inside a dialog.
    return h1 && !h1.closest('[role="dialog"], [aria-modal="true"]') ? h1 : null;
  }

  function findTarget(el) {
    if (!(el instanceof Element)) return null;
    const page = pageStore();
    if (page) {
      const header = headerOf(el);
      if (header) return { ...page, key: page.id, anchor: null, card: header, onStorePage: true };
    }

    let hit = null;
    const direct = el.closest('a[href]');
    const store = storeOf(direct);
    if (store) {
      const card = cardRoot(direct, store.id);
      const best = storesIn(card).get(store.id);
      hit = { anchor: direct, store: best && best.store.words ? best.store : store, card };
    } else {
      // Settle this before looking further out, where the nearest link may
      // belong to the restaurant next door.
      const linkless = cardWithoutLink(el);
      if (linkless) return linkless;
      // Some cards use a sibling overlay link rather than wrapping the content.
      let node = el;
      for (let i = 0; i < MAX_CLIMB && node && node !== document.body; i++, node = node.parentElement) {
        const stores = storesIn(node);
        if (stores.size > 1) break;
        if (stores.size === 1) {
          const { anchor, store: s } = stores.values().next().value;
          hit = { anchor, store: s, card: cardRoot(anchor, s.id) };
          // A lone link far away in a big container isn't what's being pointed at.
          if (!hit.card.contains(el)) hit = null;
          break;
        }
      }
    }
    if (!hit) return null;
    // Links back to the store whose page this is ("see menu", breadcrumbs) aren't cards.
    if (page && page.id === hit.store.id) return null;
    return { ...hit.store, key: hit.store.id, anchor: hit.anchor, card: hit.card };
  }

  // A card that navigates by script, so there is no link to read. Recognized by
  // the site's own marker or, should that change, by its shape: a name that both
  // the text and a label give, next to a distance or delivery time.
  function cardWithoutLink(el) {
    let card = site.cardSelector && el.closest(site.cardSelector);
    if (!card) {
      let node = el;
      for (let i = 0; i < 16 && node && node !== document.body && !node.matches('main, ul, ol'); i++, node = node.parentElement) {
        const text = node.textContent;
        if (text.length > 1200) break;
        if (!/\d\s*(mi|min|mins)\b/.test(text)) continue;
        const names = X.confirmedNames(nameCandidates(node, null));
        if (names.length > 1) break;
        if (names.length === 1) {
          card = node;
          break;
        }
      }
    }
    if (!card || storesIn(card).size) return null;
    const target = { id: null, words: '', url: null, anchor: null, card };
    const name = extractName(target);
    return name ? { ...target, key: `name:${name}` } : null;
  }

  function nameCandidates(card, anchor) {
    const candidates = [];
    const add = (source, text) => text && candidates.push({ source, text });
    for (const sel of site.nameSelectors) for (const el of card.querySelectorAll(sel)) add('selector', el.textContent);
    for (const el of card.querySelectorAll('h1, h2, h3, h4, h5, [role="heading"]')) add('heading', el.textContent);
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('style, script, noscript') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode(), i = 0; n && i < 150; n = walker.nextNode(), i++) add('text', n.nodeValue);
    for (const el of [anchor, card, ...card.querySelectorAll('[role="group"][aria-label]')]) {
      const label = el && el.getAttribute('aria-label');
      if (label) for (const text of new Set([label, label.split(/\s*[,•·|]\s*/)[0]])) add('label', text);
    }
    for (const el of card.querySelectorAll('button[aria-label]')) add('save', X.savedName(el.getAttribute('aria-label')));
    for (const img of card.querySelectorAll('img[alt]')) add('alt', img.alt);
    return candidates;
  }

  function extractName(target) {
    const { card, anchor, words } = target;
    if (target.onStorePage) {
      const candidates = [
        { source: 'selector', text: card.textContent },
        { source: 'text', text: document.title.split(/\s+[|\-–—]\s+/)[0] },
      ];
      return X.pickName(candidates, words) || X.tidy(card.textContent) || words;
    }
    return X.pickName(nameCandidates(card, anchor), words) || words;
  }

  // The page's own React state knows which store a card opens even when the
  // markup doesn't say. Undocumented, so any surprise just means "unknown".
  function storeIdFromPage(card, name) {
    try {
      const inner = [...card.querySelectorAll('span, h2, h3, div')].find((e) => !e.children.length && X.tidy(e.textContent) === name);
      for (const el of [inner, card]) {
        const raw = el && (el.wrappedJSObject || el);
        const key = raw && Object.keys(raw).find((k) => k.startsWith('__reactFiber$'));
        const id = key && X.storeIdFromFiber(raw[key]);
        if (id) return id;
      }
    } catch (e) {
      // fall through
    }
    return null;
  }

  // ---------- finding the restaurant's address ----------

  function addressFromDocument(doc, want) {
    const texts = (sel) => [...doc.querySelectorAll(sel)].map((s) => s.textContent);
    return X.addressFromPage(
      {
        jsonLd: texts('script[type="application/ld+json"]'),
        json: texts('script#__NEXT_DATA__, script[type="application/json"]'),
        scripts: texts('script:not([type]), script[type="text/javascript"]').filter((t) => t.includes('__next_f')),
      },
      want
    );
  }

  async function addressFor(target, name) {
    const want = { id: target.id, name };
    if (target.onStorePage) {
      // After in-app navigation the document can still describe the previous
      // store; addressFromDocument only accepts data identifiable as this one.
      const a = addressFromDocument(document, want);
      if (a && (a.street || a.lat != null)) return a;
    }
    if (!target.url || !settings.fetchStorePage) return null;
    const hit = addressCache.get(target.id);
    if (hit && Date.now() < hit.until) return hit.address;
    if (Date.now() < noFetchUntil) return null;

    let address = null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), PAGE_FETCH_TIMEOUT);
    try {
      // content.fetch (Firefox) sends the request as the page would, cookies included.
      const doFetch = typeof content !== 'undefined' && content.fetch ? content.fetch.bind(content) : fetch;
      const res = await doFetch(target.url, { credentials: 'include', signal: ctl.signal });
      if (res.ok) address = addressFromDocument(new DOMParser().parseFromString(await res.text(), 'text/html'), want);
      // An id we inferred has to lead to a page about the same restaurant.
      if (address && target.inferredId && address.name && !X.sameName(address.name, name)) address = null;
      else if (res.status === 403 || res.status === 429) noFetchUntil = Date.now() + FETCH_COOLDOWN;
    } catch (e) {
      address = null;
    } finally {
      clearTimeout(timer);
    }
    addressCache.set(target.id, { address, until: address ? Infinity : Date.now() + MISS_TTL });
    return address;
  }

  // ---------- lookup flow ----------

  async function run(target) {
    const seq = ++requestSeq;
    const name = extractName(target);
    if (!target.id && site.urlFor) {
      const id = storeIdFromPage(target.card, name);
      if (id) target = { ...target, id, url: site.urlFor(id), inferredId: true };
    }
    const stale = () => seq !== requestSeq || !current || current.key !== target.key;
    const show = (res) => RH.tooltip.show(target.card, res);
    const ask = (address) =>
      browser.runtime.sendMessage({ type: 'lookup', name, hint: target.words, hintHasCity: !!site.slugEndsWithCity, address, site: site.id });

    show({ status: 'loading', query: name });
    try {
      let address = target.onStorePage ? await addressFor(target, name) : null;
      if (stale()) return;
      let res = await ask(address);
      if (stale()) return;
      // Anything not already pinned to a place is worth checking against the
      // restaurant's own address before presenting it as this restaurant's record.
      const settled = res.status === 'error' || res.status === 'nocoverage' || (res.status === 'ok' && res.verified && !res.ambiguous);
      if (!settled && !address && !target.onStorePage && target.url && settings.fetchStorePage) {
        show({ ...res, refining: true });
        address = await addressFor(target, name);
        if (stale()) return;
        if (address) res = await ask(address);
        if (stale()) return;
      }
      show(res);
    } catch (e) {
      if (!stale()) show({ status: 'error', query: name, error: String((e && e.message) || e) });
    }
  }

  function cancelShow() {
    clearTimeout(showTimer);
    showTimer = null;
  }

  // Dismisses the visible tooltip. A show already pending for another card survives.
  function hide() {
    clearTimeout(hideTimer);
    hideTimer = null;
    clearInterval(watchTimer);
    watchTimer = null;
    current = null;
    pinned = false;
    requestSeq++;
    RH.tooltip.hide();
  }

  // These sites navigate and re-render without a page load; don't leave a
  // tooltip behind for a card that is gone.
  function watch() {
    clearInterval(watchTimer);
    watchTimer = setInterval(() => {
      if (current && (!current.card.isConnected || current.href !== location.href)) reset();
    }, 300);
  }

  function reset() {
    cancelShow();
    hide();
  }

  // The tooltip is click-through so it never blocks the cards beneath it;
  // Shift pins it in place and makes its links clickable.
  document.addEventListener(
    'mouseover',
    (e) => {
      if (pinned) return;
      const target = findTarget(e.target);
      if (target && current && current.key === target.key && current.card === target.card) {
        clearTimeout(hideTimer);
        hideTimer = null;
        cancelShow();
        return;
      }
      if (current && !hideTimer) hideTimer = setTimeout(hide, HIDE_DELAY);
      cancelShow();
      if (!target) return;
      showTimer = setTimeout(() => {
        showTimer = null;
        clearTimeout(hideTimer);
        hideTimer = null;
        if (!target.card.isConnected) return;
        current = { key: target.key, card: target.card, href: location.href };
        watch();
        run(target);
      }, settings.hoverDelay);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') reset();
      else if (e.key === 'Shift' && current && !pinned) {
        pinned = true;
        clearTimeout(hideTimer);
        hideTimer = null;
        RH.tooltip.setPinned(true);
      }
    },
    true
  );
  document.addEventListener('mousedown', (e) => pinned && !RH.tooltip.contains(e.target) && reset(), true);
  document.addEventListener('mouseleave', () => !pinned && reset());
  // Only scrolling that moves the card matters; auto-advancing carousels elsewhere don't.
  window.addEventListener(
    'scroll',
    (e) => {
      if (current && !RH.tooltip.contains(e.target) && (e.target === document || e.target.contains(current.card))) reset();
    },
    { passive: true, capture: true }
  );
})();
