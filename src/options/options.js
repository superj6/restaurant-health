const $ = (id) => document.getElementById(id);
const send = (msg) => browser.runtime.sendMessage(msg);

let settings;

async function save(patch) {
  settings = await send({ type: 'setSettings', settings: patch });
  paint();
}

function paint() {
  $('homeStatus').textContent = settings.home
    ? `Set to ${settings.home.label || `${settings.home.lat.toFixed(4)}, ${settings.home.lng.toFixed(4)}`}`
    : 'Not set';
  $('defaultProvider').value = settings.defaultProvider;
  $('fetchStorePage').checked = settings.fetchStorePage;
  $('hoverDelay').value = settings.hoverDelay;
}

async function paintScc(promise) {
  $('sccStatus').textContent = 'Loading…';
  const s = await promise;
  $('sccStatus').textContent = s && s.loaded
    ? `${s.facilities.toLocaleString()} facilities, downloaded ${new Date(s.fetchedAt).toLocaleString()}`
    : `Not loaded${s && s.error ? `: ${s.error}` : ''}`;
}

$('geo').addEventListener('click', () => {
  $('homeStatus').textContent = 'Locating…';
  navigator.geolocation.getCurrentPosition(
    (pos) => save({ home: { lat: pos.coords.latitude, lng: pos.coords.longitude, label: null } }),
    (err) => ($('homeStatus').textContent = `Couldn't get location: ${err.message}`),
    { maximumAge: 600000, timeout: 15000 }
  );
});

$('setZip').addEventListener('click', async () => {
  const zip = $('zip').value.trim();
  const c = await send({ type: 'sccZip', zip });
  if (c && c.lat != null) save({ home: { lat: c.lat, lng: c.lng, label: `ZIP ${zip}` } });
  else $('homeStatus').textContent = `No Santa Clara County facilities found in ZIP ${zip}; enter coordinates instead.`;
});

$('setLatLng').addEventListener('click', () => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec($('latlng').value);
  if (!m || Math.abs(+m[1]) > 90 || Math.abs(+m[2]) > 180) {
    $('homeStatus').textContent = 'Enter coordinates as "latitude, longitude".';
    return;
  }
  save({ home: { lat: +m[1], lng: +m[2], label: null } });
});

$('clearHome').addEventListener('click', () => save({ home: null }));
$('defaultProvider').addEventListener('change', (e) => save({ defaultProvider: e.target.value }));
$('fetchStorePage').addEventListener('change', (e) => save({ fetchStorePage: e.target.checked }));
$('hoverDelay').addEventListener('change', (e) => {
  const v = Math.min(3000, Math.max(100, Number(e.target.value) || 400));
  save({ hoverDelay: v });
});
$('sccRefresh').addEventListener('click', () => paintScc(send({ type: 'sccRefresh' })));

async function testLookup() {
  const name = $('testName').value.trim();
  if (!name) return;
  const street = $('testStreet').value.trim();
  const city = $('testCity').value.trim();
  $('testOut').textContent = 'Looking up…';
  const res = await send({ type: 'lookup', name, address: street || city ? { street, city } : undefined });
  const lines = [`status: ${res.status}${res.provider ? ` · ${res.provider.label}` : ''}${res.error ? ` · ${res.error}` : ''}`];
  if (res.status === 'ok') {
    lines.push(`${res.ambiguous ? `ambiguous (${res.totalPeers} candidates)` : 'single match'} · confidence ${res.confidence}`);
    for (const m of res.matches) {
      lines.push('', `${m.business.name} — ${m.business.address}, ${m.business.city}`);
      lines.push(`  ${m.rating.label}${m.score ? ` · ${m.score.text}` : ''}${m.rating.date ? ` · ${m.rating.date}` : ''}`);
      for (const v of m.violations || []) lines.push(`  ${v.critical ? '[MAJOR]' : '[minor]'} ${v.description}`);
    }
  }
  $('testOut').textContent = lines.join('\n');
}
$('testGo').addEventListener('click', testLookup);
$('testName').addEventListener('keydown', (e) => e.key === 'Enter' && testLookup());

(async () => {
  const providers = await send({ type: 'providers' });
  for (const p of providers) $('defaultProvider').append(new Option(p.label, p.id));
  settings = await send({ type: 'getSettings' });
  paint();
  paintScc(send({ type: 'sccStatus' }));
})();
