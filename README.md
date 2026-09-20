# Restaurant Health Ratings

Firefox extension: hover over a restaurant on DoorDash, Uber Eats, Postmates,
Grubhub, Seamless, or Caviar and see its official health-inspection result —
placard/grade, score, date, violations, and inspection history.

## Install

**Try it (resets when Firefox restarts):** open `about:debugging#/runtime/this-firefox`
→ *Load Temporary Add-on…* → pick `manifest.json`.

**Keep it installed:** release Firefox only runs signed add-ons. Either

- sign it for yourself (free, not publicly listed): create API keys at
  <https://addons.mozilla.org/developers/addon/api/key/>, then
  `npx web-ext sign --channel=unlisted --api-key=… --api-secret=…` and open the resulting `.xpi`; or
- use Firefox Developer Edition / Nightly, set `xpinstall.signatures.required` to
  `false` in `about:config`, run `npx web-ext build`, and install the zip from `about:addons`.

Then click the toolbar icon to open the options page and **set your location** —
it's what lets the extension pick the right branch of a chain.

## Using it

Rest the pointer on a restaurant card (or the title on a restaurant's page).
The tooltip is click-through so it never blocks the cards under it; press
**Shift** to pin it (links become clickable, truncated text expands), **Esc** or
click elsewhere to dismiss.

## Coverage

| Region | Source | How |
| --- | --- | --- |
| Santa Clara County, CA | County Dept. of Environmental Health (`data.sccgov.org`) | Whole dataset (~10k facilities) cached locally, refreshed weekly; matching is instant and offline, violations fetched on demand |
| New York City | DOHMH (`data.cityofnewyork.us`) | Live query |
| Chicago | CDPH (`data.cityofchicago.org`) | Live query |
| Austin / Travis County | Austin Public Health (`data.austintexas.gov`) | Live query |

Inspection data isn't nationally standardized; every health department publishes
(or doesn't) in its own way. San Francisco's and Dallas's public feeds stopped
updating (2019 and 2024), and King County's now requires a login, so they're not included.

**Adding a jurisdiction** that publishes on Socrata is one config object in
`src/background/providers/socrata.js` (dataset id, name/date/geo columns, a
`toRecord` row mapper, and a `covers` bounding box) plus its domain in
`manifest.json` permissions.

## How matching works

Ordering apps show a brand name; health departments record a legal name plus
store number. `src/background/matcher.js` scores name similarity (IDF-weighted
token overlap, with a character-bigram fallback) and then looks for location evidence:

1. address fragments in the card name or URL slug (`…-369-s-winchester-blvd`),
2. if still unsure, the restaurant page's `schema.org` JSON-LD address (fetched in
   the background, only on hover, cached; can be turned off in options),
3. your saved location, used only to order otherwise-equal chain branches.

If it still can't tell branches apart it lists them rather than guessing, and
anything short of a confident match is labelled as such.

The restaurant's region decides which data source is queried; with no address
known it assumes your saved location's region, then the default region (Santa Clara County).

## Privacy

Requests go only to the four government open-data APIs above (restaurant name,
and coordinates/ZIP of the *restaurant* when known). Your saved location stays in
local extension storage and is never sent anywhere.

## Development

```
node test/live.js [scc|nyc|chicago|austin]   # matching against the live APIs
node test/e2e.js                              # real headless Firefox + fixture page → screenshots in test/out/
npx web-ext@7 lint --ignore-files "test/**"  # (latest web-ext needs Node 20+)
```

`test/e2e.js` needs `firefox`, `geckodriver`, and `zip` on the PATH.

Site detection (`src/content/sites.js`) keys off store-URL shapes rather than CSS
classes, so it should survive site redesigns; if a site changes its URL scheme,
that file is the place to update.
