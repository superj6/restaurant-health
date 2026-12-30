// End-to-end check in real Firefox: node test/e2e.js [outDir]
// Serves pages that mimic DoorDash's markup, installs a copy of the extension
// patched to run on localhost (and with its tooltip readable from the page),
// moves a real pointer over things, and checks what the tooltip says.
// Screenshots go to outDir. The feed cards copy the structure of real ones from
// doordash.com/home (Dec 2026); store pages are modelled on descriptions.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'test', 'out'));
const PORT = 8377;
const DRIVER = 'http://127.0.0.1:4455';
// Large sites restrict what may run or be parsed on their pages; the extension has to cope.
const CSP = "default-src 'self'; script-src 'nonce-t' 'strict-dynamic'; style-src 'self' 'nonce-t'; connect-src 'self'; require-trusted-types-for 'script'; trusted-types site-only";

// A home-page card: photo carousel with dishes, then the name; no link anywhere.
const feedCard = (id, name, testid = 'store-card-container') => `<div class="card" data-testid="${testid}">
  <div><div role="group" aria-label="${name}"><button aria-label="Previous photo">&lt;</button><button aria-label="Next photo">&gt;</button>
    <div data-anchor-id="WindowShoppingCarousel"><div><div data-testid="hero-image-scrim"></div><picture><img id="${id}-photo" class="ph" alt="${name}" src="/x.png"></picture></div></div>
    <div><div><span>Regular Breakfast Burrito</span><div><span>·</span><span>$13.25</span></div></div><span>#3 Most Liked</span></div></div></div>
  <div><div><div><span id="${id}">${name}</span></div><button aria-label="Save ${name}">♡</button></div>
    <div><div role="img" aria-label="4.6 stars, 3k+ reviews"><span>4.6</span><span>(3k+)</span></div><span>·</span><span>1.4 mi</span><span>·</span><span>23 min</span></div></div></div>`;
// What React leaves on the page's elements: the card's own component knows its
// store, the carousel above it knows all of them.
const REACT = `<script nonce="t">
  const click = (id) => ({ click: { name: 'navigate', data: JSON.stringify({ uri: 'store/' + id + '/?cursor=x', domain: 'https://www.doordash.com/' }) } });
  const carousel = { memoizedProps: { facets: [{ events: click(4242) }, { events: click(5151) }] }, return: null };
  const host = (el, up) => (el['__reactFiber$k3y'] = { memoizedProps: { className: 'x' }, return: up });
  const card = document.querySelector('#lopez').closest('.card');
  host(document.querySelector('#lopez'), host(card, { memoizedProps: { facet: { events: click(4242) } }, return: carousel }));
  host(document.querySelector('#espuela').closest('.card'), carousel);
</script>`;

const FIXTURE = `<!doctype html><meta charset="utf-8"><title>fixture</title>
<style nonce="t">body{font:14px sans-serif;margin:12px} .grid{display:grid;grid-template-columns:repeat(3,210px);gap:10px}
.card{display:block;border:1px solid #ccc;border-radius:10px;padding:10px;color:inherit;text-decoration:none;position:relative}
.card a{color:inherit;text-decoration:none} .ph{display:block;height:30px;background:#ddd;border-radius:6px;margin-bottom:8px}.ov{position:absolute;inset:0}
#carousel{width:200px;height:30px;overflow:auto;white-space:nowrap}</style>
<header>Delivering to <span>1 Private Home Way, San Jose, CA 95112</span></header>
<div class="grid">
  <div class="card" data-anchor-id="StoreCard"><a href="/store/12345/678/?event_type=promo"><span class="ph"></span></a>
    <span>Buy 1, get 1 free</span><br><a href="/store/orenchi-ramen-los-altos-12345/"><span id="single">Orenchi Ramen</span></a><br>
    <span>4.7 (2k+) • 1.2 mi • 25 min</span> <a href="/store/12345/item/9">Tonkotsu</a></div>
  <a id="chain" class="card" href="/store/chipotle-mexican-grill-24680/"><span class="ph"></span>
    <span>Chipotle Mexican Grill</span><br><span>4.5 (900+) • 3.0 mi • 30 min</span></a>
  <div class="card"><a class="ov" href="/store/777001/"></a><span class="ph"></span>
    <h3 id="overlay" style="margin:0">Pho Ha Noi</h3><span>$0 Delivery Fee • 20 min</span></div>
  <div class="card" data-testid="card.store" role="link" tabindex="0"><span class="ph"></span>
    <span>Sponsored</span><br><span id="nolink">Taqueria La Bamba</span><br><span>4.6 (300+)</span></div>
  <a id="missing" class="card" href="/store/zzyzx-nonexistent-bistro-777/"><span class="ph"></span>
    <span>Zzyzx Nonexistent Bistro</span><br><span>New • 2.0 mi</span></a>
  <a id="outside" class="card" href="/store/burger-king-fremont-888/"><span class="ph"></span><span>Burger King</span></a>
  <a id="blocked" class="card" href="/store/chipotle-mexican-grill-403403/"><span class="ph"></span><span>Chipotle Mexican Grill</span></a>
  ${feedCard('espuela', 'Taqueria La Espuela')}
  ${feedCard('lopez', 'Lopez Taqueria')}
  ${feedCard('renamed', 'Orenchi Ramen', 'some-new-name')}
</div><div id="carousel"><div style="width:900px">other restaurants</div></div>${REACT}`;

const ld = (name, a) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Restaurant', name, address: { '@type': 'PostalAddress', streetAddress: a.street, addressLocality: a.city, addressRegion: a.state, postalCode: a.zipCode }, geo: { latitude: a.lat, longitude: a.lng } })}</script>`;
// Streamed the way Next.js does it: one row, split over two script tags.
const flight = (id, name, address) => {
  const customer = { consumer: { id: '1', defaultAddress: { street: '1 Private Home Way', city: 'San Jose', state: 'CA', zipCode: '95112', lat: 37.35, lng: -121.88 } } };
  const row = `7:${JSON.stringify(['$', '$L8', null, { ...customer, storeHeader: { id, name, address } }])}\n`;
  return [row.slice(0, 90), row.slice(90)].map((t) => `<script>(self.__next_f=self.__next_f||[]);self.__next_f.push([1,${JSON.stringify(t)}])</script>`).join('');
};
const GREAT_MALL = { street: '246 Great Mall Dr', city: 'Milpitas', state: 'CA', zipCode: '95035', lat: 37.4157, lng: -121.8977 };
const CARMINE = { street: '7 Carmine St', city: 'New York', state: 'NY', zipCode: '10014', lat: 40.7306, lng: -74.0021 };
const page = (name, data, body = '') => `<!doctype html><meta charset="utf-8"><title>${name} | DoorDash</title>${data}<main><h1 id="title" style="width:300px">${name}</h1>${body}</main>`;

const STORES = {
  24680: page('Chipotle Mexican Grill', flight('24680', 'Chipotle Mexican Grill', GREAT_MALL)),
  4242: page('Lopez Taqueria', flight('4242', 'Lopez Taqueria', { street: '614 E Evelyn Ave', city: 'Sunnyvale', state: 'CA', zipCode: '94086', lat: null, lng: null })),
  555: page("Joe's Pizza", ld("Joe's Pizza", CARMINE), '<a id="item" href="/store/555/item/42">Cheese Pizza</a>'),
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
  const tipPath = path.join(build, 'src/content/tooltip.js');
  fs.writeFileSync(tipPath, fs.readFileSync(tipPath, 'utf8').replace("mode: 'closed'", "mode: 'open'"));
  const xpi = path.join(build, 'ext.xpi');
  execFileSync('zip', ['-qr', xpi, '.'], { cwd: build });

  const fetched = [];
  const server = http.createServer((req, res) => {
    const m = /^\/store\/(?:[^/?]*-)?(\d+)/.exec(req.url);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('content-security-policy', CSP);
    if (m) fetched.push(m[1]);
    if (m && m[1] === '403403') res.writeHead(403).end('Just a moment...');
    else if (m) res.end(STORES[m[1]] || '<!doctype html><h1>no structured data here</h1>');
    else res.end(FIXTURE);
  }).listen(PORT);

  const driver = spawn('geckodriver', ['--port', '4455'], { stdio: 'ignore' });
  let sessionId;
  try {
    for (let i = 0; i < 60 && !(await fetch(`${DRIVER}/status`).then((r) => r.ok, () => false)); i++) await sleep(250);
    const session = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'moz:firefoxOptions': { args: ['-headless', '--width=1000', '--height=1000'] } } } });
    sessionId = session.sessionId;
    const s = `/session/${sessionId}`;
    await wd('POST', `${s}/moz/addon/install`, { addon: fs.readFileSync(xpi).toString('base64'), temporary: true });

    const js = (script, ...args) => wd('POST', `${s}/execute/sync`, { script, args });
    const tip = () => js(`const h = document.querySelector('[data-restaurant-health]'); const t = h && h.shadowRoot.querySelector('.tip');
      return t && !t.hidden ? t.innerText.replace(/\\s+/g, ' ') : '';`);
    const move = async (selector) => {
      const actions = [{ type: 'pointerMove', origin: 'viewport', x: 960, y: 760, duration: 0 }];
      if (selector) {
        const el = await wd('POST', `${s}/element`, { using: 'css selector', value: selector });
        actions.push({ type: 'pointerMove', origin: el, x: 0, y: 0, duration: 60 });
      }
      await wd('POST', `${s}/actions`, { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
    };
    const open = (p) => wd('POST', `${s}/url`, { url: `http://localhost:${PORT}${p}` });

    let failed = 0;
    let shot = 0;
    async function report(label, pass, text) {
      if (!pass) failed++;
      const file = `${String(++shot).padStart(2, '0')}-${label.replace(/\W+/g, '-')}.png`;
      fs.writeFileSync(path.join(OUT, file), Buffer.from(await wd('GET', `${s}/screenshot`), 'base64'));
      console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}\n     ${text.slice(0, 190) || '(no tooltip)'}`);
    }
    // Hovers, then waits until the tooltip matches (or for `want` null, stays away).
    async function hover(label, selector, want, wait = 9000) {
      await move(null);
      await sleep(250);
      await move(selector);
      if (!want) {
        await sleep(1200);
        const text = await tip();
        return report(label, !text, text);
      }
      let text = '';
      for (const end = Date.now() + wait; Date.now() < end; await sleep(150)) if (want.test((text = await tip()))) break;
      return report(label, want.test(text), text);
    }

    await open('/');
    await hover('one card, several links to the store', '#single', /ORENCHI RAMEN 170 STATE/, 30000); // includes the first county download
    await js("document.querySelector('#carousel').scrollLeft = 200");
    await sleep(500);
    await report('unrelated carousel scrolling keeps the tooltip', /ORENCHI/.test(await tip()), await tip());
    await hover('chain branch found through streamed page data', '#chain', /246 GREAT MALL DR(?!.*several)/);
    await hover('overlay link with an id-only URL', '#overlay', /several possible matches Couldn't tell.*1228 S ABEL/);
    await hover('card without any link', '#nolink', /LA BAMBA TAQUERIA/);
    await hover('home-page card, over its name', '#espuela', /LA ESPUELA MEXICAN FOOD 854 W DANA/);
    await hover('home-page card, over its photo', '#espuela-photo', /LA ESPUELA MEXICAN FOOD 854 W DANA/);
    await hover('home-page card of a chain, resolved through page state', '#lopez', /LOPEZ TAQUERIA #6 614 E EVELYN AV(?!.*several)/);
    await hover('home-page card after its markers are renamed', '#renamed', /ORENCHI RAMEN 170 STATE/);
    await hover('unknown restaurant', '#missing', /Nothing matching “Zzyzx Nonexistent Bistro”/);
    await hover('restaurant outside the county', '#outside', /Fremont isn't covered/);
    await hover('site refuses the background request', '#blocked', /several possible matches Couldn't tell/);
    await js(`const a = document.querySelector('#chain'); a.setAttribute('href', '/store/in-n-out-burger-sunnyvale-9001/'); a.querySelectorAll('span')[1].textContent = 'In-N-Out Burger';`);
    await hover('a card reused for another restaurant', '#chain', /604 E EL CAMINO/);
    await js('document.querySelector("#chain").remove()');
    await sleep(700);
    await report('tooltip goes away with its card', !/604 E EL CAMINO/.test(await tip()), await tip());

    await open('/store/joes-pizza-new-york-555/');
    await hover('store page in New York', '#title', /JOE'S PIZZA 7 CARMINE/);
    await hover('menu item is not a restaurant', '#item', null);
    // In-app navigation: new URL and title, but the page data still describes Joe's.
    await js(`history.pushState({}, '', '/store/chipotle-mexican-grill-24680/'); document.querySelector('#title').textContent = 'Chipotle Mexican Grill';`);
    await hover('store page after in-app navigation', '#title', /246 GREAT MALL DR/);

    console.log(failed ? `\n${failed} FAILED` : '\nall passed');
    process.exitCode = failed ? 1 : 0;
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
