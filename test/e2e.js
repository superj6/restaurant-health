// End-to-end check in real Firefox: node test/e2e.js [outDir]
// Serves a fixture that mimics ordering-site markup, installs a copy of the
// extension patched to also run on localhost, hovers each card with real
// pointer events, and saves screenshots (the tooltip's shadow root is closed,
// so screenshots are how the result is inspected).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'test', 'out'));
const PORT = 8377;
const DRIVER = 'http://127.0.0.1:4455';

const FIXTURE = `<!doctype html><meta charset="utf-8"><title>fixture</title>
<style>body{font:14px sans-serif;margin:24px;max-width:560px} .grid{display:grid;grid-template-columns:repeat(2,250px);gap:20px}
.card{display:block;border:1px solid #ccc;border-radius:10px;padding:10px;color:inherit;text-decoration:none;position:relative}
.ph{height:70px;background:#ddd;border-radius:6px;margin-bottom:8px}.ov{position:absolute;inset:0}</style>
<div class="grid">
  <a id="single" class="card" data-anchor-id="StoreCard" href="/store/orenchi-ramen-los-altos-12345/"><div class="ph"></div>
    <span>Sponsored</span><br><span data-telemetry-id="store.name">Orenchi Ramen</span><br><span>4.7 (2k+) • 1.2 mi • 25 min</span></a>
  <a id="chain" class="card" href="/store/chipotle-mexican-grill-24680/"><div class="ph"></div>
    <span>Chipotle Mexican Grill</span><br><span>4.5 (900+) • 3.0 mi • 30 min</span></a>
  <div class="card"><a class="ov" href="/store/pho-ha-noi/AbC123"></a><div class="ph"></div>
    <h3 id="overlay" style="margin:0">Pho Ha Noi</h3><span>$0 Delivery Fee • 20 min</span></div>
  <a id="missing" class="card" href="/store/zzyzx-nonexistent-bistro-777/"><div class="ph"></div>
    <span>Zzyzx Nonexistent Bistro</span><br><span>New • 2.0 mi</span></a>
</div>`;

const STORE_PAGE = (name, addr) => `<!doctype html><title>${name}</title>
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Restaurant', name, address: { '@type': 'PostalAddress', ...addr.address }, geo: addr.geo })}</script>
<h1 id="title">${name}</h1>`;

const STORES = {
  'chipotle-mexican-grill-24680': ['Chipotle Mexican Grill', { address: { streetAddress: '246 Great Mall Dr', addressLocality: 'Milpitas', addressRegion: 'CA', postalCode: '95035' }, geo: { latitude: 37.4157, longitude: -121.8977 } }],
  'joes-pizza-555': ["Joe's Pizza", { address: { streetAddress: '7 Carmine St', addressLocality: 'New York', addressRegion: 'NY', postalCode: '10014' }, geo: { latitude: 40.7306, longitude: -74.0021 } }],
};

async function wd(method, url, body) {
  const res = await fetch(DRIVER + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (json.value && json.value.error) throw new Error(`${url}: ${json.value.message}`);
  return json.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const build = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-e2e-'));
  execFileSync('cp', ['-r', path.join(ROOT, 'manifest.json'), path.join(ROOT, 'src'), path.join(ROOT, 'icons'), build]);
  const manifestPath = path.join(build, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.content_scripts[0].matches.push('http://localhost/*');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const sitesPath = path.join(build, 'src/content/sites.js');
  fs.writeFileSync(sitesPath, fs.readFileSync(sitesPath, 'utf8').replace('(doordash\\.com|trycaviar\\.com)$', '(doordash\\.com|trycaviar\\.com|localhost)$'));
  const xpi = path.join(build, 'ext.xpi');
  execFileSync('zip', ['-qr', xpi, '.'], { cwd: build });

  const server = http.createServer((req, res) => {
    const m = /^\/store\/([^/]+)/.exec(req.url);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (m && STORES[m[1]]) res.end(STORE_PAGE(...STORES[m[1]]));
    else if (m) res.end('<!doctype html><h1>no structured data here</h1>');
    else res.end(FIXTURE);
  }).listen(PORT);

  const driver = spawn('geckodriver', ['--port', '4455'], { stdio: 'ignore' });
  let sessionId;
  try {
    await sleep(1500);
    const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'moz:firefoxOptions': { args: ['-headless', '--width=1000', '--height=760'] } } } });
    sessionId = session.sessionId;
    const s = `/session/${sessionId}`;
    await wd('POST', `${s}/moz/addon/install`, { addon: fs.readFileSync(xpi).toString('base64'), temporary: true });
    await sleep(6000); // let the county index download

    async function hoverShot(selector, file, waitMs) {
      const el = await wd('POST', `${s}/element`, { using: 'css selector', value: selector });
      const id = Object.values(el)[0];
      await wd('POST', `${s}/actions`, { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', origin: 'viewport', x: 900, y: 600, duration: 0 },
        { type: 'pointerMove', origin: { 'element-6066-11e4-a52e-4f735466cecf': id }, x: 0, y: 0, duration: 100 },
      ] }] });
      await sleep(waitMs || 3000);
      fs.writeFileSync(path.join(OUT, file), Buffer.from(await wd('GET', `${s}/screenshot`), 'base64'));
      console.log('saved', file);
    }

    await wd('POST', `${s}/url`, { url: `http://localhost:${PORT}/` });
    await hoverShot('#single', '1-single.png');
    await hoverShot('#chain', '2-chain-resolved-by-store-page.png', 4000);
    await hoverShot('#overlay', '3-overlay-link-ambiguous.png');
    await hoverShot('#missing', '4-not-found.png');
    await wd('POST', `${s}/url`, { url: `http://localhost:${PORT}/store/joes-pizza-555/` });
    await hoverShot('#title', '5-store-page-nyc.png', 4000);
  } finally {
    if (sessionId) await wd('DELETE', `/session/${sessionId}`).catch(() => {});
    driver.kill();
    server.close();
    fs.rmSync(build, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
