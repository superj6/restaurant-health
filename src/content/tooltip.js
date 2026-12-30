// Tooltip UI. Lives in a shadow root so neither side's CSS leaks; all remote
// text goes in via textContent.
(function (root) {
  const RH = (root.RH = root.RH || {});

  const CSS = `
    :host { all: initial; }
    .tip {
      --bg: #ffffff; --fg: #1b1f24; --muted: #5d6673; --line: #e3e6ea; --chip: #f2f4f6;
      position: fixed; z-index: 2147483647; width: 340px; max-width: calc(100vw - 16px); box-sizing: border-box;
      max-height: calc(100vh - 16px); overflow-y: auto;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 12px;
      box-shadow: 0 10px 32px rgba(0,0,0,.22); padding: 12px 14px;
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; text-align: left;
      pointer-events: none;
    }
    .tip.pinned { pointer-events: auto; outline: 2px solid #4c8dff; }
    .tip.pinned .hint { display: none; }
    @media (prefers-color-scheme: dark) {
      .tip { --bg: #1e2227; --fg: #e8eaed; --muted: #9aa3ae; --line: #343a42; --chip: #2a2f36; }
    }
    .head { display: flex; align-items: center; gap: 10px; }
    .pill { font-weight: 700; font-size: 12px; letter-spacing: .04em; padding: 4px 10px; border-radius: 999px; color: #fff; white-space: nowrap; }
    .pill.good { background: #1a7f37; } .pill.warn { background: #f2c037; color: #3b2f00; }
    .pill.bad { background: #c62828; } .pill.unknown { background: #7a828c; }
    .score { font-size: 18px; font-weight: 700; margin-left: auto; white-space: nowrap; }
    .name { font-weight: 600; margin-top: 8px; }
    .name:first-child { margin-top: 0; }
    .muted { color: var(--muted); font-size: 12px; }
    .section { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--line); }
    .label { font-size: 11px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); margin-bottom: 4px; }
    ul { margin: 0; padding: 0; list-style: none; }
    li.v { display: flex; gap: 6px; padding: 2px 0; }
    li.v .d { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
    .tip.pinned li.v .d { display: block; }
    .tag { flex: none; align-self: flex-start; font-size: 10px; font-weight: 700; border-radius: 4px; padding: 1px 5px; margin-top: 1px; background: var(--chip); color: var(--muted); }
    .tag.major { background: #c62828; color: #fff; }
    .hist { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; color: var(--muted); }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; background: #7a828c; }
    .dot.good { background: #1a7f37; } .dot.warn { background: #f2c037; } .dot.bad { background: #c62828; }
    .row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid var(--line); }
    .row:first-of-type { border-top: 0; }
    .row .pill { font-size: 10px; padding: 3px 7px; }
    .row .grow { flex: 1; min-width: 0; }
    .foot { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); }
    a { color: inherit; text-decoration: underline; }
    .spin { display: inline-block; width: 10px; height: 10px; border: 2px solid var(--line); border-top-color: var(--muted); border-radius: 50%; animation: s .8s linear infinite; margin-right: 6px; vertical-align: -1px; }
    @keyframes s { to { transform: rotate(360deg); } }
  `;

  let host = null;
  let tip = null;

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid) el.append(kid);
    return el;
  }

  function ensure() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.setAttribute('data-restaurant-health', '');
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.append(h('style', { text: CSS }));
    tip = h('div', { class: 'tip', role: 'tooltip' });
    tip.hidden = true;
    shadow.append(tip);
    document.documentElement.append(host);
  }

  function parseDay(iso) {
    const [y, m, d] = String(iso).split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function fmtDate(iso) {
    return iso ? parseDay(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  }

  function ago(iso) {
    if (!iso) return '';
    const months = Math.round((Date.now() - parseDay(iso).getTime()) / (30.44 * 24 * 3600 * 1000));
    if (months < 1) return 'this month';
    if (months < 12) return `${months} mo ago`;
    const years = months / 12;
    return `${years >= 2 ? Math.round(years) : years.toFixed(1)} yr ago`;
  }

  function distanceText(m) {
    const d = m.match && (m.match.dist != null ? m.match.dist : m.match.homeDist);
    if (d == null) return null;
    const miles = d / 1609.34;
    return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi${m.match.dist != null ? '' : ' from you'}`;
  }

  function addressLine(b) {
    return [b.address, b.city].filter(Boolean).join(', ');
  }

  function renderMatch(res) {
    const m = res.matches[0];
    const out = [
      h('div', { class: 'head' },
        h('span', { class: `pill ${m.rating.tier}`, text: m.rating.label }),
        m.score ? h('span', { class: 'score', text: m.score.text }) : null),
      h('div', { class: 'name', text: m.business.name }),
      h('div', { class: 'muted', text: addressLine(m.business) }),
    ];
    if (m.rating.date) {
      const type = (m.inspections.find((i) => i.date === m.rating.date) || {}).type;
      out.push(h('div', { class: 'muted', text: `Inspected ${fmtDate(m.rating.date)} (${ago(m.rating.date)})${type ? ` · ${type}` : ''}` }));
    }
    // A passed follow-up can sit on top of a poor routine inspection; say which is which.
    if (m.score && m.score.date && m.score.date !== m.rating.date) {
      const src = m.inspections.find((i) => i.date === m.score.date && i.score != null) || {};
      out.push(h('div', { class: 'muted', text: `Score is from the ${fmtDate(m.score.date)} inspection${src.label ? `, which was: ${src.label}` : ''}` }));
    }

    if (m.violations) {
      const major = m.violations.filter((v) => v.critical).length;
      const title = m.violations.length
        ? `Violations · ${major} major, ${m.violations.length - major} minor${m.violationsDate && m.violationsDate !== m.rating.date ? ` · ${fmtDate(m.violationsDate)}` : ''}`
        : 'No violations recorded';
      const shown = m.violations.slice(0, 5);
      out.push(h('div', { class: 'section' },
        h('div', { class: 'label', text: title }),
        h('ul', null, shown.map((v) =>
          h('li', { class: 'v', title: v.comment || null },
            h('span', { class: `tag${v.critical ? ' major' : ''}`, text: v.critical ? 'MAJOR' : 'minor' }),
            h('span', { class: 'd', text: v.description })))),
        m.violations.length > shown.length ? h('div', { class: 'muted', text: `+ ${m.violations.length - shown.length} more` }) : null));
    }

    const earlier = m.inspections.filter((i) => i.date !== m.rating.date || i.tier == null).slice(0, 4);
    if (earlier.length) {
      out.push(h('div', { class: 'section' },
        h('div', { class: 'label', text: 'Earlier inspections' }),
        h('div', { class: 'hist' }, earlier.map((i) =>
          h('span', { title: [i.type, i.label].filter(Boolean).join(' · ') },
            h('span', { class: `dot ${i.tier || ''}` }),
            `${fmtDate(i.date)}${i.score != null ? ` · ${i.score}` : ''}`)))));
    }

    const caveat = res.confidence !== 'high'
      ? `${res.confidence === 'medium' ? 'Probable' : 'Uncertain'} match for “${res.query}” — check the address. `
      : res.verified ? null : 'Matched by name only — check the address. ';
    out.push(footer(res, caveat, m.url));
    return out;
  }

  function renderAmbiguous(res) {
    const more = res.totalPeers > res.matches.length ? ` (showing ${res.matches.length} of ${res.totalPeers})` : '';
    const sameName = new Set(res.matches.map((m) => m.business.name)).size === 1;
    const lead = res.byAddress
      ? [`No record under the name “${res.query}”`, `Registered at this address${more} — it may share this kitchen or use another name:`]
      : [`“${res.query}” has several possible matches`, res.refining ? 'Finding which one this is…' : `Couldn't tell which one this is${more}.`];
    return [
      h('div', { class: 'name', text: lead[0] }),
      h('div', { class: 'muted', text: lead[1] }),
      h('div', { class: 'section' }, res.matches.map((m) =>
        h('div', { class: 'row' },
          h('div', { class: 'grow' },
            sameName ? null : h('div', { text: m.business.name }),
            h('div', { class: sameName ? null : 'muted', text: addressLine(m.business) }),
            h('div', { class: 'muted', text: [m.score && m.score.text, fmtDate(m.rating.date), distanceText(m)].filter(Boolean).join(' · ') })),
          h('span', { class: `pill ${m.rating.tier}`, text: m.rating.label })))),
      footer(res, res.refining || res.locationKnown ? null : 'Set your location in the extension options to sort by distance. '),
    ];
  }

  function footer(res, lead, deepLink) {
    const p = res.provider;
    return h('div', { class: 'foot', title: p.scale || null },
      lead || null,
      'Source: ',
      h('a', { href: deepLink || p.url, target: '_blank', rel: 'noopener noreferrer', text: p.agency || p.label }),
      h('span', { class: 'hint', text: ' · Shift to pin' }));
  }

  function notFoundText(res) {
    const region = res.provider ? ` in ${res.provider.label}` : '';
    if (res.elsewhere) {
      const n = res.elsewhere === 1 ? 'a record' : `${res.elsewhere} records`;
      return `There ${res.elsewhere === 1 ? 'is' : 'are'} ${n} for “${res.query}”${region}, but not at ${res.address || "this restaurant's address"}.`;
    }
    return `Nothing matching “${res.query}”${region}. It may operate under a different legal name.`;
  }

  function render(res) {
    switch (res.status) {
      case 'loading':
        return [h('div', { class: 'muted' }, h('span', { class: 'spin' }), `Looking up inspections for “${res.query}”…`)];
      case 'ok':
        return res.ambiguous ? renderAmbiguous(res) : renderMatch(res);
      case 'notfound':
        return [
          h('div', { class: 'name', text: 'No inspection record found' }),
          h('div', { class: 'muted', text: res.refining ? `Checking where “${res.query}” is…` : notFoundText(res) }),
        ];
      case 'nocoverage':
        return [
          h('div', { class: 'name', text: 'No data source for this area' }),
          h('div', { class: 'muted', text: `${res.where || 'This location'} isn't covered yet. Covered: Santa Clara County, New York City, Chicago, Austin.` }),
        ];
      default:
        return [
          h('div', { class: 'name', text: 'Lookup failed' }),
          h('div', { class: 'muted', text: res.error || 'Unknown error' }),
        ];
    }
  }

  let lastRect = null;

  function place(anchorEl) {
    // The page may have re-rendered the card away while we were looking it up.
    const r = anchorEl.isConnected || !lastRect ? anchorEl.getBoundingClientRect() : lastRect;
    lastRect = r;
    const w = tip.offsetWidth;
    const hgt = tip.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const gap = 8;
    let left;
    let top;
    if (r.right + gap + w <= vw - gap) {
      left = r.right + gap;
      top = r.top;
    } else if (r.left - gap - w >= gap) {
      left = r.left - gap - w;
      top = r.top;
    } else {
      left = r.left;
      top = r.bottom + gap + hgt <= vh ? r.bottom + gap : r.top - gap - hgt;
    }
    tip.style.left = `${Math.max(gap, Math.min(left, vw - w - gap))}px`;
    tip.style.top = `${Math.max(gap, Math.min(top, vh - hgt - gap))}px`;
  }

  RH.tooltip = {
    show(anchorEl, res) {
      ensure();
      tip.replaceChildren(...render(res));
      tip.hidden = false;
      tip.scrollTop = 0;
      place(anchorEl);
    },
    hide() {
      if (!tip) return;
      tip.hidden = true;
      tip.classList.remove('pinned');
    },
    setPinned(on) {
      if (tip) tip.classList.toggle('pinned', on);
    },
    contains(node) {
      return !!host && (node === host || host.contains(node));
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
