// Live smoke test against the real open-data APIs: node test/live.js
// Prints how app-style restaurant names resolve in each jurisdiction.
const path = require('path');
const mem = {};
globalThis.browser = {
  storage: { local: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) } },
};
for (const f of ['matcher.js', 'providers/scc.js', 'providers/socrata.js']) {
  require(path.join('..', 'src', 'background', f));
}
const RH = globalThis.RH;
const provider = (id) => RH.providers.find((p) => p.id === id);

const CASES = [
  ['scc', { name: "McDonald's" }],
  ['scc', { name: "McDonald's", home: { lat: 37.3541, lng: -121.9552 } }],
  ['scc', { name: 'Chipotle Mexican Grill (369 S Winchester Blvd)' }],
  ['scc', { name: 'Chipotle Mexican Grill', hint: 'chipotle mexican grill mountain view' }],
  ['scc', { name: 'Chipotle Mexican Grill', address: { street: '246 Great Mall Dr', city: 'Milpitas', state: 'CA', lat: 37.4157, lng: -121.8977 } }],
  ['scc', { name: 'Pho Ha Noi' }],
  ['scc', { name: 'In-N-Out Burger', hint: 'in n out burger sunnyvale' }],
  ['scc', { name: "Ike's Love & Sandwiches - Santa Clara" }],
  ['scc', { name: 'Orenchi Ramen' }],
  ['scc', { name: 'Taqueria La Bamba' }],
  ['scc', { name: 'Zzyzx Nonexistent Bistro' }],
  ['scc', { name: 'Pizza' }],
  ['nyc', { name: "Joe's Pizza", address: { street: '7 Carmine St', city: 'New York', state: 'NY', zip: '10014', lat: 40.7306, lng: -74.0021 } }],
  ['nyc', { name: 'Katz’s Delicatessen' }],
  ['chicago', { name: "Lou Malnati's Pizzeria", address: { street: '439 N Wells St', city: 'Chicago', state: 'IL', lat: 41.8903, lng: -87.6338 } }],
  ['chicago', { name: 'The Purple Pig' }],
  ['austin', { name: 'Franklin Barbecue' }],
  ['austin', { name: "Torchy's Tacos", address: { street: '1822 S Congress Ave', city: 'Austin', state: 'TX', zip: '78704' } }],
];

(async () => {
  const only = process.argv[2];
  for (const [pid, input] of CASES) {
    if (only && only !== pid) continue;
    const q = RH.match.buildQuery(input);
    const t0 = Date.now();
    let out;
    try {
      out = await provider(pid).lookup(q);
    } catch (e) {
      out = { error: e.message };
    }
    const ms = Date.now() - t0;
    console.log(`\n[${pid}] ${JSON.stringify(input.name)}${input.hint ? ` hint=${input.hint}` : ''}${input.address ? ' +address' : ''}${input.home ? ' +home' : ''}  (${ms}ms)`);
    if (!out) console.log('   -> no match');
    else if (out.error) console.log('   -> ERROR', out.error);
    else {
      console.log(`   ${out.ambiguous ? `AMBIGUOUS (${out.totalPeers} peers)` : 'single'} confidence=${out.confidence}`);
      for (const m of out.matches) {
        const v = m.violations ? ` viol=${m.violations.length} (crit ${m.violations.filter((x) => x.critical).length})` : '';
        console.log(
          `   - ${m.business.name} | ${m.business.address}, ${m.business.city} | ${m.rating.label} ${m.score ? m.score.text : ''} ${m.rating.date || ''}` +
          ` | name=${m.match.name.toFixed(2)} loc=${m.match.loc.toFixed(2)}${v}`
        );
      }
    }
  }
})();
