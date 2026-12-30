// Live check against the real open-data APIs, through the real background script.
//   node test/live.js [scc|nyc|chicago|austin]
// Each case names the outcome it expects; exits non-zero if any differ. The
// regions are independent, so they can be run side by side.
const path = require('path');
const only = process.argv[2];
const mem = {};
let onMessage;
globalThis.browser = {
  storage: { local: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) } },
  runtime: { onMessage: { addListener: (f) => (onMessage = f) }, openOptionsPage() {} },
  browserAction: { onClicked: { addListener() {} } },
};
const src = (f) => require(path.join('..', 'src', 'background', f));
['net.js', 'matcher.js', 'providers/scc.js', 'providers/socrata.js'].forEach(src);
if (only && only !== 'scc') RH.providers.find((p) => p.id === 'scc').ensureIndex = async () => {}; // skip the warm-up download
src('background.js');

const HOME = { lat: 37.3541, lng: -121.9552 };
const dd = (name, hint, extra) => ({ name, hint, hintHasCity: true, ...extra });

// expect: one (address of a single match), any (address among several), none, away (recorded elsewhere only), nocoverage
const CASES = [
  ['scc', { name: "McDonald's" }, { any: /./ }],
  ['scc', { name: "McDonald's", home: HOME }, { any: /1451 COLEMAN/ }],
  ['scc', dd("McDonald's® (Story Rd)", 'mcdonalds san jose'), { one: /2680 STORY/ }],
  ['scc', { name: 'Chipotle Mexican Grill (369 S Winchester Blvd)' }, { one: /369 S WINCHESTER/ }],
  ['scc', dd('Chipotle Mexican Grill', 'chipotle mexican grill mountain view'), { any: /EL MONTE|CHARLESTON/, count: 2 }],
  ['scc', dd('Chipotle Mexican Grill', '', { address: { street: '246 Great Mall Dr', city: 'Milpitas', state: 'CA', lat: 37.4157, lng: -121.8977 } }), { one: /246 GREAT MALL/ }],
  ['scc', dd('Pho Ha Noi', 'pho ha noi palo alto'), { one: /185 UNIVERSITY/ }],
  ['scc', dd('In-N-Out Burger', 'in n out burger sunnyvale'), { one: /604 E EL CAMINO/ }],
  ['scc', { name: "Ike's Love & Sandwiches - Santa Clara" }, { any: /2235 THE ALAMEDA/ }],
  ['scc', dd("Ike's Love & Sandwiches", 'ikes love sandwiches santa clara', { address: { street: '2235 The Alameda', city: 'Santa Clara', state: 'CA', zip: '95050' } }), { one: /2235 THE ALAMEDA/ }],
  ['scc', { name: 'Orenchi Ramen' }, { one: /170 STATE/ }],
  ['scc', dd('Orenchi Ramen', 'orenchi ramen santa clara', { address: { street: '3540 Homestead Rd', city: 'Santa Clara', state: 'CA' } }), { away: true }],
  ['scc', { name: 'Taqueria La Bamba' }, { one: /ARROYO/ }],
  ['scc', { name: 'Taqueria La Espuela' }, { one: /854 W DANA/ }],
  ['scc', { name: 'Lopez Taqueria' }, { any: /./ }],
  ['scc', dd('Burger King', 'burger king fremont'), { nocoverage: /Fremont/ }],
  ['scc', { name: 'Zzyzx Nonexistent Bistro' }, { none: true }],
  ['scc', { name: 'Pizza' }, { none: true }],
  ['nyc', { name: "Joe's Pizza", address: { street: '7 Carmine St', city: 'New York', state: 'NY', zip: '10014', lat: 40.7306, lng: -74.0021 } }, { one: /7 CARMINE/ }],
  ['nyc', dd('Joes Pizza', 'joes pizza new york', { address: { street: '7 Carmine St', city: 'New York', state: 'NY', zip: '10014' } }), { one: /7 CARMINE/ }],
  ['nyc', dd('Katz\u2019s Delicatessen', 'katzs delicatessen new york'), { one: /205 EAST HOUSTON/ }],
  ['chicago', { name: "Lou Malnati's Pizzeria", address: { street: '439 N Wells St', city: 'Chicago', state: 'IL', lat: 41.8903, lng: -87.6338 } }, { one: /439 N WELLS/ }],
  ['chicago', { name: "Lou Malnati's Pizzeria", address: { street: '439 N Wells St', city: 'Chicago', state: 'IL', zip: '60654' } }, { one: /439 N WELLS/ }],
  ['chicago', dd('The Purple Pig', 'the purple pig chicago'), { one: /444 N MICHIGAN/ }],
  ['austin', dd('Franklin Barbecue', 'franklin barbecue austin'), { one: /1001 E 3rd/ }],
  ['austin', { name: "Torchy's Tacos", address: { street: '1822 S Congress Ave', city: 'Austin', state: 'TX', zip: '78704' } }, { one: /1822 S Congress/ }],
];

function check(out, want) {
  const at = (out.matches || []).map((m) => m.business.address);
  if (want.one) return out.status === 'ok' && !out.ambiguous && want.one.test(at[0]);
  if (want.any) return out.status === 'ok' && out.ambiguous && at.some((a) => want.any.test(a)) && (!want.count || at.length === want.count);
  if (want.away) return out.status === 'notfound' && out.elsewhere > 0;
  if (want.nocoverage) return out.status === 'nocoverage' && want.nocoverage.test(out.where);
  return out.status === 'notfound' && !out.elsewhere;
}

(async () => {
  let failed = 0;
  for (const [region, { home, ...input }, want] of CASES) {
    if (only && only !== region) continue;
    await onMessage({ type: 'setSettings', settings: { home: home || null, defaultProvider: region } });
    const t0 = Date.now();
    const out = await onMessage({ type: 'lookup', ...input });
    const pass = check(out, want);
    if (!pass) failed++;
    const where = input.address ? ` @ ${input.address.street}` : input.hint ? ` [${input.hint}]` : '';
    console.log(`${pass ? 'ok  ' : 'FAIL'} [${region}] ${input.name}${where}${home ? ' +home' : ''}  (${Date.now() - t0}ms)`);
    console.log(`     ${out.status}${out.error ? `: ${out.error}` : ''}${out.where ? ` ${out.where}` : ''}${out.elsewhere ? ` elsewhere=${out.elsewhere}` : ''}${out.confidence ? ` ${out.confidence}${out.verified ? ' verified' : ''}${out.ambiguous ? ` ambiguous(${out.totalPeers})` : ''}` : ''}`);
    for (const m of out.matches || []) {
      console.log(`     - ${m.business.name} | ${m.business.address}, ${m.business.city} | ${m.rating.label} ${m.score ? m.score.text : ''} ${m.rating.date || ''} | name=${m.match.name.toFixed(2)} loc=${m.match.loc.toFixed(2)}${m.violations ? ` viol=${m.violations.length}` : ''}`);
    }
  }
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exitCode = failed ? 1 : 0;
})();
