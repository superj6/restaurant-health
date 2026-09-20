// Watches for the pointer resting on a restaurant (a store link/card, or the
// title of a store page), asks the background script for its inspection
// record, and shows it in a tooltip.
(function () {
  const site = RH.siteFor(location.hostname);
  if (!site) return;

  const HIDE_DELAY = 180;
  const PAGE_FETCH_TIMEOUT = 5000;
  const BADGE_WORDS = /^(sponsored|ad|new|promoted|dashpass|top offer|popular|closed|open|pickup|delivery|featured|save|free)\b/i;

  let settings = { hoverDelay: 400, fetchStorePage: true };
  let current = null; // {key, card}
  let showTimer = null;
  let hideTimer = null;
  let requestSeq = 0;
  let pinned = false;
  const targetCache = new WeakMap();
  const addressCache = new Map();

  browser.runtime.sendMessage({ type: 'getSettings' }).then((s) => s && !s.error && (settings = s), () => {});
  browser.storage.onChanged.addListener((changes) => {
    if (changes.settings) settings = { ...settings, ...changes.settings.newValue };
  });

  // ---------- finding the restaurant under the pointer ----------

  function storeMatch(a) {
    if (!a || !a.href) return null;
    let u;
    try {
      u = new URL(a.href, location.href);
    } catch (e) {
      return null;
    }
    if (!site.host.test(u.hostname)) return null;
    const m = site.storePath.exec(u.pathname);
    return m ? { url: u.origin + u.pathname, slug: decodeURIComponent(m[1]) } : null;
  }

  function storeLinksIn(el) {
    const found = new Map();
    for (const a of el.querySelectorAll('a[href]')) {
      const m = storeMatch(a);
      if (m && !found.has(m.url)) found.set(m.url, { a, m });
      if (found.size > 1) break;
    }
    return found;
  }

  // The card is the largest ancestor that still contains only this one store link.
  function cardRoot(anchor, url) {
    let card = anchor;
    for (let i = 0; i < 6 && card.parentElement && card.parentElement !== document.body; i++) {
      const links = storeLinksIn(card.parentElement);
      if (links.size !== 1 || !links.has(url)) break;
      card = card.parentElement;
    }
    return card;
  }

  function findTarget(el) {
    if (!(el instanceof Element)) return null;
    if (targetCache.has(el)) return targetCache.get(el);
    let result = null;

    const direct = el.closest('a[href]');
    const dm = storeMatch(direct);
    if (dm) {
      result = { ...dm, anchor: direct, card: cardRoot(direct, dm.url) };
    } else {
      // Some cards use a sibling overlay link rather than wrapping the content.
      let node = el;
      for (let i = 0; i < 6 && node && node !== document.body; i++, node = node.parentElement) {
        const links = storeLinksIn(node);
        if (links.size > 1) break;
        if (links.size === 1) {
          const { a, m } = links.values().next().value;
          result = { ...m, anchor: a, card: cardRoot(a, m.url) };
          break;
        }
      }
    }

    if (!result) {
      const h1 = el.closest('h1');
      const pm = h1 && site.storePath.exec(location.pathname);
      if (pm) {
        result = { url: location.origin + location.pathname, slug: decodeURIComponent(pm[1]), anchor: null, card: h1, onStorePage: true };
      }
    }
    targetCache.set(el, result);
    return result;
  }

  function tidy(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function plausibleName(s) {
    return s.length >= 2 && s.length <= 70 && /[A-Za-z]/.test(s) && !BADGE_WORDS.test(s) &&
      !/^\$|\d\s*min\b|\d\s*mi\b|^\d+(\.\d+)?\s*(\(|★|stars?)|delivery fee|% off|\bratings?\b/i.test(s);
  }

  function extractName(target) {
    const { card, anchor, slug } = target;
    if (target.onStorePage) return tidy(card.textContent);
    for (const sel of site.nameSelectors) {
      const el = card.querySelector(sel);
      if (el && plausibleName(tidy(el.textContent))) return tidy(el.textContent);
    }
    const heading = card.querySelector('h1, h2, h3, h4, [role="heading"]');
    if (heading && plausibleName(tidy(heading.textContent))) return tidy(heading.textContent);

    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = tidy(n.nodeValue);
      if (plausibleName(text)) return text;
    }
    const label = tidy(anchor && anchor.getAttribute('aria-label'));
    if (label && plausibleName(label.split(',')[0])) return tidy(label.split(',')[0]);
    const img = card.querySelector('img[alt]');
    if (img && plausibleName(tidy(img.alt))) return tidy(img.alt);
    return tidy(site.slugWords(slug).replace(/-/g, ' '));
  }

  // ---------- finding the restaurant's address ----------

  function addressFromDocument(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try {
        data = JSON.parse(script.textContent);
      } catch (e) {
        continue;
      }
      const stack = [data];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          stack.push(...node);
          continue;
        }
        const a = node.address;
        if (a && typeof a === 'object' && (a.streetAddress || a.addressLocality)) {
          const geo = node.geo || {};
          return {
            name: typeof node.name === 'string' ? node.name : null,
            street: a.streetAddress || '',
            city: a.addressLocality || '',
            state: a.addressRegion || '',
            zip: a.postalCode || '',
            lat: geo.latitude != null ? Number(geo.latitude) : null,
            lng: geo.longitude != null ? Number(geo.longitude) : null,
          };
        }
        if (node['@graph']) stack.push(node['@graph']);
      }
    }
    return null;
  }

  async function addressFor(target, name) {
    if (target.onStorePage) {
      const a = addressFromDocument(document);
      // After in-app navigation the JSON-LD can still describe the previous store.
      const first = (s) => tidy(s).toLowerCase().replace(/[^a-z0-9 ]/g, '').split(' ')[0];
      return a && (!a.name || first(a.name) === first(name)) ? a : null;
    }
    if (addressCache.has(target.url)) return addressCache.get(target.url);
    let result = null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), PAGE_FETCH_TIMEOUT);
    try {
      // content.fetch (Firefox) sends the request as the page would, cookies included.
      const doFetch = typeof content !== 'undefined' && content.fetch ? content.fetch.bind(content) : fetch;
      const res = await doFetch(target.url, { credentials: 'include', signal: ctl.signal });
      if (res.ok) result = addressFromDocument(new DOMParser().parseFromString(await res.text(), 'text/html'));
    } catch (e) {
      result = null;
    } finally {
      clearTimeout(timer);
    }
    addressCache.set(target.url, result);
    return result;
  }

  // ---------- lookup flow ----------

  async function run(target) {
    const seq = ++requestSeq;
    const name = extractName(target);
    const hint = site.slugWords(target.slug).replace(/-/g, ' ');
    const stale = () => seq !== requestSeq || !current || current.key !== target.url;
    const ask = (address) => browser.runtime.sendMessage({ type: 'lookup', name, hint, address, site: site.id });

    RH.tooltip.show(target.card, { status: 'loading', query: name });
    try {
      let address = target.onStorePage ? await addressFor(target, name) : null;
      let res = await ask(address);
      if (stale()) return;
      const settled = res.status === 'ok' && !res.ambiguous;
      if (!settled && !address && settings.fetchStorePage && !target.onStorePage) {
        RH.tooltip.show(target.card, { ...res, refining: true });
        address = await addressFor(target, name);
        if (stale()) return;
        if (address) res = await ask(address);
        if (stale()) return;
      }
      RH.tooltip.show(target.card, res);
    } catch (e) {
      if (!stale()) RH.tooltip.show(target.card, { status: 'error', query: name, error: String((e && e.message) || e) });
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
    current = null;
    pinned = false;
    requestSeq++;
    RH.tooltip.hide();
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
      if (target && current && current.key === target.url) {
        clearTimeout(hideTimer);
        hideTimer = null;
        return;
      }
      if (current && !hideTimer) hideTimer = setTimeout(hide, HIDE_DELAY);
      cancelShow();
      if (!target) return;
      showTimer = setTimeout(() => {
        showTimer = null;
        clearTimeout(hideTimer);
        hideTimer = null;
        current = { key: target.url, card: target.card };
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
  window.addEventListener('scroll', (e) => current && !RH.tooltip.contains(e.target) && reset(), { passive: true, capture: true });
})();
