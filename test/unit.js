// Offline tests, no network or browser needed: node --test test/unit.js
// Facility names and addresses are real Santa Clara County records.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
for (const f of ['content/sites.js', 'content/extract.js', 'background/net.js', 'background/matcher.js', 'background/providers/scc.js', 'background/providers/socrata.js']) {
  require(path.join('..', 'src', f));
}
const { match: M, extract: X } = globalThis.RH;
const DD = RH.siteFor('www.doordash.com');
const url = (p, site = DD, host = 'https://www.doordash.com') => RH.parseStoreUrl(site, p, host);

// ---------- URLs ----------

test('DoorDash store URLs all resolve to the same store id', () => {
  for (const p of [
    '/store/chipotle-mexican-grill-san-jose-282104/',
    '/store/chipotle-mexican-grill-san-jose-282104/1234567/',
    '/store/chipotle-mexican-grill-san-jose-282104/?event_type=autocomplete&pickup=false',
    '/store/282104', '/store/282104/1234567/', '/en-US/store/chipotle-282104/', '/convenience/store/282104/',
    'https://www.doordash.com/store/282104/',
  ]) assert.equal(url(p).id, '282104', p);
  assert.equal(url('/store/chipotle-mexican-grill-san-jose-282104/').words, 'chipotle mexican grill san jose');
  assert.equal(url('/store/282104/').words, '');
  assert.equal(url("/store/denny's-saratoga-springs-800933/28870947/").words, "denny's saratoga springs");
});

test('menu items and non-store pages are not stores', () => {
  assert.equal(url('/store/282104/item/99887766/').sub, true);
  assert.equal(url('/convenience/store/1741509/category/deals').sub, true);
  assert.equal(url('/store/chipotle-282104/1234567/').sub, false);
  for (const p of ['/search/store/pizza?event_type=search', '/orders/', '/store/', 'https://example.com/store/a-1/', 'javascript:void(0)', '/business/chipotle-1234/']) assert.equal(url(p), null, p);
  assert.equal(url('/store/100%-juice-san-jose-77/').id, '77'); // malformed escape
});

test('Uber Eats and Grubhub URLs', () => {
  const ue = RH.siteFor('www.ubereats.com');
  const a = url('/store/chipotle-369-s-winchester-blvd/AbCdEf123', ue, 'https://www.ubereats.com');
  assert.deepEqual([a.id, a.words, a.sub], ['AbCdEf123', 'chipotle 369 s winchester blvd', false]);
  assert.equal(url('/store/chipotle/AbC/sec/sub/item', ue, 'https://www.ubereats.com').sub, true);
  assert.equal(url('/restaurant/ikes-place-san-jose/1234567', RH.siteFor('www.grubhub.com'), 'https://www.grubhub.com').id, '1234567');
});

// ---------- names ----------

const pick = (texts, slug) => X.pickName(texts.map((t) => (Array.isArray(t) ? { source: t[0], text: t[1] } : { source: 'text', text: t })), slug);

test('the name is picked over badges, promos and metadata', () => {
  assert.equal(pick(['Sponsored', 'Orenchi Ramen', '4.7 (2k+) • 1.2 mi • 25 min'], 'orenchi ramen los altos'), 'Orenchi Ramen');
  assert.equal(pick(['Buy 1, get 1 free', 'Closes at 9:00 PM', '$0 delivery fee', 'Pho Ha Noi'], 'pho ha noi milpitas'), 'Pho Ha Noi');
  assert.equal(pick(['Bestsellers near you', 'Ramen, Japanese', 'Orenchi Ramen'], 'orenchi ramen los altos'), 'Orenchi Ramen');
  assert.equal(pick([['heading', 'Great value picks'], 'Pho Ha Noi'], 'pho ha noi milpitas'), 'Pho Ha Noi');
  assert.equal(pick(['Sponsored', '4.5', '20% off'], 'x'), null);
});

test('names that begin with a badge word survive', () => {
  for (const n of ['New York Pizza', 'New England Lobster Market', 'Save Mart', 'Popular Bakery', 'Open Kitchen', 'Free Range Chicken', '99 Ranch Market', '7-Eleven', '85°C Bakery Cafe']) {
    assert.equal(pick(['Sponsored', n, '4.5 (900+)'], ''), n);
  }
  assert.equal(pick(['New', 'New York Pizza'], 'new york pizza san jose'), 'New York Pizza');
});

// The text of a real home-page card (Dec 2026): dishes come first, there's no
// link, and the name is only distinguished by being repeated in labels.
const FEED_CARD = [
  ['text', 'Regular Breakfast Burrito'], ['text', '·'], ['text', '$13.25'], ['text', '#3 Most Liked'], ['text', 'Chilaquiles'], ['text', '89% (28)'],
  ['text', 'Taqueria La Espuela'], ['text', '4.6'], ['text', '(3k+)'], ['text', '1.4 mi'], ['text', '23 min'], ['text', 'Sponsored'],
  ['label', 'Taqueria La Espuela'], ['save', X.savedName('Save Taqueria La Espuela')], ['alt', 'Taqueria La Espuela'],
];
test('a DoorDash feed card gives the restaurant, not a dish', () => {
  assert.equal(pick(FEED_CARD, ''), 'Taqueria La Espuela');
  assert.deepEqual(X.confirmedNames(FEED_CARD.map(([source, text]) => ({ source, text }))), ['Taqueria La Espuela']);
  assert.equal(X.savedName('Remove Lopez Taqueria from your saved stores'), 'Lopez Taqueria');
  assert.equal(X.savedName('Next photo'), null);
});

test('store id from React state', () => {
  const chain = (...props) => props.reduceRight((ret, memoizedProps) => ({ memoizedProps, return: ret }), null);
  const id = (...props) => X.storeIdFromFiber(chain(...props));
  const click = (n) => ({ events: { click: { data: JSON.stringify({ uri: `store/${n}/?cursor=abc`, domain: 'https://www.doordash.com/' }) } } });
  assert.equal(id({ className: 'x' }, null, { facet: click(49234) }), '49234');
  assert.equal(id({ store: { storeId: 49234, items: [{ url: '/store/49234/item/9/' }] } }), '49234');
  assert.equal(id({ logging: '{\\"store_id\\":\\"49234\\"}' }), '49234');
  assert.equal(id({ a: 1 }, { feed: [click(1111), click(2222)] }), null); // a whole carousel
  assert.equal(id({ a: 1 }, { feed: [click(1111), click(2222)] }, { page: click(3333) }), null); // ...and nothing above it
  assert.equal(id({ href: 'search/store/7-eleven' }), null);
  const loop = { x: click(49234) };
  loop.self = loop;
  assert.equal(id(loop), '49234');
});

// ---------- addresses ----------

const flight = (...rows) => {
  const text = rows.join('');
  const cut = Math.floor(text.length / 2); // rows really do get split across chunks
  return [text.slice(0, cut), text.slice(cut)].map((t) => `self.__next_f.push([1,${JSON.stringify(t)}])`);
};
const STORE = { id: '282104', name: 'Chipotle Mexican Grill' };
const ADDR = { street: '246 Great Mall Dr', city: 'Milpitas', state: 'CA', zipCode: '95035', lat: 37.4157, lng: -121.8977 };

test('address from JSON-LD, ignoring the site operator', () => {
  const jsonLd = [
    JSON.stringify({ '@type': 'Organization', name: 'DoorDash', address: { streetAddress: '303 2nd St', addressLocality: 'San Francisco', addressRegion: 'CA' } }),
    JSON.stringify({ '@graph': [{ '@type': 'Restaurant', name: 'Chipotle Mexican Grill', address: { streetAddress: '246 Great Mall Dr', addressLocality: 'Milpitas', addressRegion: 'CA', postalCode: '95035' }, geo: { latitude: '37.4157', longitude: '-121.8977' } }] }),
    '{not json',
  ];
  assert.deepEqual(X.addressFromPage({ jsonLd }, STORE), { street: '246 Great Mall Dr', city: 'Milpitas', state: 'CA', zip: '95035', lat: 37.4157, lng: -121.8977, name: 'Chipotle Mexican Grill' });
});

test('address from streamed Next.js data, never the customer address', () => {
  const customer = { consumer: { id: '9', defaultAddress: { street: '1 Private Home Way', city: 'San Jose', state: 'CA', zipCode: '95112', lat: 37.3, lng: -121.8 } } };
  const store = { storeHeader: { id: '282104', name: 'Chipotle Mexican Grill', deliveryAddress: { street: '1 Private Home Way', city: 'San Jose' }, address: ADDR } };
  const rows = ['1:"$Sreact.fragment"\n', `2:T${Buffer.byteLength('naïve “text”\n3:{"x"').toString(16)},naïve “text”\n3:{"x"`, `4:${JSON.stringify(['$', 'div', null, customer])}\n`, `5:["$","$L9",null,${JSON.stringify({ data: JSON.stringify(store) })}]\n`];
  const a = X.addressFromPage({ scripts: flight(...rows) }, STORE);
  assert.deepEqual([a.street, a.zip, a.lat], ['246 Great Mall Dr', '95035', 37.4157]);
  assert.equal(X.addressFromPage({ scripts: flight(rows[2]) }, STORE), null);
});

test('data left over from another store is ignored', () => {
  const other = { store: { id: '555', name: 'Pho Ha Noi', address: { ...ADDR, street: '1228 S Abel St' } } };
  assert.equal(X.addressFromPage({ json: [JSON.stringify(other)] }, STORE), null);
  const nearby = { store: { id: '282104', name: 'Chipotle Mexican Grill', nearby: [other.store] } };
  assert.equal(X.addressFromPage({ json: [JSON.stringify(nearby)] }, STORE), null);
});

test('one-line addresses', () => {
  const want = { street: '1795 Hillsdale Ave', city: 'San Jose', state: 'CA', zip: '95124' };
  assert.deepEqual(X.parseUsAddress('1795 Hillsdale Ave, San Jose, CA 95124, USA'), want);
  assert.deepEqual(X.parseUsAddress('1795 Hillsdale Ave, Ste 70, San Jose, CA 95124-1234'), want);
  assert.deepEqual(X.parseUsAddress('1795 Hillsdale Ave, San Jose, CA, 95124'), want);
  const json = [JSON.stringify({ storeId: 282104, displayAddress: '1795 Hillsdale Ave, San Jose, CA 95124' })];
  assert.equal(X.addressFromPage({ json }, STORE).city, 'San Jose');
  const faq = { '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Where?', acceptedAnswer: { '@type': 'Answer', text: 'Chipotle Mexican Grill is located at 246 Great Mall Dr, Milpitas, CA 95035.' } }] };
  assert.equal(X.addressFromPage({ jsonLd: [JSON.stringify(faq)] }, STORE).street, '246 Great Mall Dr');
});

// ---------- matching ----------

test('street addresses compare across notations', () => {
  const same = (a, b) => {
    const [x, y] = [M.parseAddress(a), M.parseAddress(b)];
    return x.num === y.num && M.sameStreet(x.street, y.street);
  };
  assert.ok(same('797 First Street', '797 1ST ST'));
  assert.ok(same('369 S Winchester Blvd #10', '369 S WINCHESTER BL'));
  assert.ok(same('1039 El Monte Ave', '1039-A EL MONTE AV'));
  assert.ok(same('120 3rd Ave', '120 3 AVENUE'));
  assert.ok(same('37-15 Main St', '3715 MAIN STREET'));
  assert.ok(!same('100 El Camino Real', '100 EL MONTE AV'));
});

let n = 0;
const fac = (name, address, city, extra = {}) => M.prepare({ id: `F${++n}`, name, address, city, lat: null, lng: null, last: '20260101', ...extra });
const run = (input, facs, patch) => {
  const q = Object.assign(M.buildQuery(input), patch);
  return M.decide(facs.map((cand) => ({ cand, score: M.scoreCandidate(q, cand) })), q);
};
const top = (d) => d && d.matches[0] && d.matches[0].cand;

test('county spellings of one name', () => {
  for (const [app, county] of [
    ["McDonald's® (Story Rd)", "MCDONALD'S #1855"], ['KFC', 'KENTUCKY FRIED CHICKEN @ 983'], ['KFC', 'KFC/A&W RESTAURANT'],
    ['Taco Bell', 'Taco Bell - 24783'], ["Sam's BBQ", "SAM'S BAR-B-QUE"], ["Denny's", 'DENNY’S RESTAURANT # 6917'],
    ['Olive Garden Italian Restaurant', 'OLIVE GARDEN ITALIAN REST #1184'], ['Long House', 'LONG HOUSE, THE'],
    ['Pho Hanoi', 'PHO HA NOI'], ['Central Gas', 'GRAND PETROLEUM INC DBA CENTRAL GAS CAMPBELL'], ['Café Rouge', 'CAFE ROUGE'],
  ]) {
    const d = run({ name: app }, [fac(county, '1 MAIN ST', 'CAMPBELL'), fac('GOLDEN DRAGON', '2 MAIN ST', 'CAMPBELL')]);
    assert.equal(top(d) && top(d).name, county, app);
  }
});

test('numbers in a name count, store numbers do not', () => {
  const d = run({ name: 'BBQ 152' }, [fac('BBQ HOUSE', '1 A ST', 'GILROY'), fac('BBQ 152', '2 A ST', 'GILROY')]);
  assert.equal(top(d).name, 'BBQ 152');
  assert.equal(run({ name: 'Pho 909' }, [fac('PHO 111', '1 A ST', 'GILROY')]), null);
});

test('branch numbers do not single out one branch', () => {
  const lopez = ['LOPEZ TAQUERIA', 'LOPEZ TAQUERIA 3', 'LOPEZ TAQUERIA #6', 'LOPEZ TAQUERIA 7'].map((n, i) => fac(n, `${i + 1}00 EVELYN AV`, 'SUNNYVALE'));
  const d = run({ name: 'Lopez Taqueria' }, lopez);
  assert.deepEqual([d.ambiguous, d.totalPeers], [true, 4]);
  assert.equal(top(run({ name: 'Lopez Taqueria', address: { street: '300 Evelyn Ave', city: 'Sunnyvale' } }, lopez)).name, 'LOPEZ TAQUERIA #6');
  assert.equal(top(run({ name: 'Pho 88' }, [fac('PHO 99', '1 B ST', 'GILROY'), fac('PHO 88', '2 B ST', 'GILROY')])).name, 'PHO 88');
});

test('similar letters are not a match', () => {
  const d = run({ name: 'Taqueria La Espuela' }, [fac('TAQUERIA EL ABUELO', '1005 LINCOLN AV', 'SAN JOSE'), fac('LA ESPUELA MEXICAN FOOD', '854 W DANA ST', 'MOUNTAIN VIEW')]);
  assert.deepEqual([top(d).name, d.ambiguous], ['LA ESPUELA MEXICAN FOOD', false]);
  assert.equal(run({ name: 'Golden Wok' }, [fac('THE WOK', '3050 HECKER PASS HY', 'GILROY')]), null);
});

const IKES = [
  fac('IKES LOVE AND SANDWICHES', '1795 HILLSDALE AV 70', 'SAN JOSE'), fac("IKE'S LOVE AND SANDWICHES", '5385 PROSPECT RD', 'SAN JOSE'),
  fac("IKE'S PLACE", '2235 THE ALAMEDA', 'SANTA CLARA'), fac("IKE'S LOVE AND SANDWICHES", '1253 W EL CAMINO REAL STE A', 'SUNNYVALE'),
];
test('an address picks the branch even when its recorded name is looser', () => {
  const d = run({ name: "Ike's Love & Sandwiches", address: { street: '2235 The Alameda', city: 'Santa Clara', state: 'CA' } }, IKES);
  assert.deepEqual([top(d).name, d.ambiguous, d.verified], ["IKE'S PLACE", false, true]);
});

test('a city in the URL separates branches', () => {
  const d = run({ name: "Ike's Love & Sandwiches", hint: 'ikes love sandwiches sunnyvale' }, IKES, { hintCity: 'SUNNYVALE' });
  assert.deepEqual([top(d).city, d.ambiguous, d.verified, d.confidence], ['SUNNYVALE', false, true, 'high']);
  const none = run({ name: "Ike's Love & Sandwiches", hint: 'ikes love sandwiches santa clara' }, IKES, { hintCity: 'SANTA CLARA' });
  assert.deepEqual([top(none).name, none.ambiguous], ["IKE'S PLACE", true]);
});

test('a different branch is never passed off as this one', () => {
  const only = [fac('ORENCHI RAMEN', '170 STATE ST # 107', 'LOS ALTOS')];
  const d = run({ name: 'Orenchi Ramen', address: { street: '3540 Homestead Rd', city: 'Santa Clara', state: 'CA' } }, only);
  assert.deepEqual([d.matches.length, d.elsewhere], [0, 1]);
  const geo = [fac('ORENCHI RAMEN', '170 STATE ST', 'LOS ALTOS', { lat: 37.378, lng: -122.116 })];
  assert.equal(run({ name: 'Orenchi Ramen', address: { street: '', lat: 37.337, lng: -121.998 } }, geo).matches.length, 0);
});

test('an unknown name at a known address lists who is registered there', () => {
  const d = run({ name: 'MrBeast Burger', address: { street: '2235 The Alameda', city: 'Santa Clara' } }, IKES);
  assert.deepEqual([d.byAddress, d.confidence, top(d).name], [true, 'low', "IKE'S PLACE"]);
});

test('duplicate records at one address collapse to the latest inspection', () => {
  const d = run({ name: 'Mollie Stones Market' }, [
    fac('MOLLIE STONES MARKET', '164 CALIFORNIA AV', 'PALO ALTO', { last: '20240101' }), fac('MOLLIE STONES MARKET', '164 CALIFORNIA AV', 'PALO ALTO', { last: '20260406' }),
  ]);
  assert.deepEqual([d.ambiguous, top(d).last], [false, '20260406']);
});

// ---------- regions ----------

test('regions go by city and state before coordinates', () => {
  const at = (loc) => (RH.providers.find((p) => p.covers(loc)) || {}).id;
  assert.equal(at({ city: 'MILPITAS', state: 'CA', lat: 37.43, lng: -121.9 }), 'scc');
  assert.equal(at({ city: 'SANTA CRUZ', state: 'CA', lat: 36.97, lng: -122.03 }), undefined);
  assert.equal(at({ city: 'JERSEY CITY', state: 'NJ', zip: '07302', lat: 40.72, lng: -74.05 }), undefined);
  assert.equal(at({ city: 'ASTORIA', state: 'NY' }), 'nyc');
  assert.equal(at({ city: 'OAK PARK', state: 'IL', lat: 41.885, lng: -87.78 }), undefined);
  assert.equal(at({ zip: '95035' }), 'scc');
});
