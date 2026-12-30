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

**Finding the restaurant on the page.** `src/content/sites.js` recognizes store URLs
(all of DoorDash's forms count as one store: `/store/name-city-123/`, `/store/123/456/`,
`/convenience/store/123/`; menu-item links are ignored). Text on the card that agrees
with the words in the URL is taken as the name, so promo lines and cuisine labels
aren't mistaken for it. DoorDash's home-page cards contain no link and list dishes
before the restaurant, so there the name is the text the card repeats in its labels
("Save Lopez Taqueria"), and the store id is read from the page's React state
(undocumented; if it goes missing, chains are listed instead of resolved).

**Finding its address.** Used in this order:

1. an address in the card name or URL (`…-369-s-winchester-blvd`, `(Story Rd)`),
2. the city DoorDash puts at the end of its URLs,
3. if that doesn't settle it, the restaurant's page (fetched in the background, only
   on hover, cached; can be turned off in options). `src/content/extract.js` reads
   schema.org JSON-LD, Next.js streamed data (`self.__next_f`) and `__NEXT_DATA__`, and
   accepts an address only if it's attached to that store's id or name — those pages
   also contain *your* delivery address. If the site refuses the request, it isn't
   asked again for 10 minutes,
4. your saved location, used only to order otherwise-equal chain branches.

**Finding the record.** `src/background/matcher.js` scores name similarity (IDF-weighted
token overlap, with a character-bigram fallback, and allowances for how departments write
names: `KFC/A&W`, `LONG HOUSE, THE`, `Taco Bell - 24783`) and combines it with the location
evidence. When the restaurant's address is known, a record somewhere else is never
shown as its rating. Outcomes it can't settle are listed or labelled, not guessed:
several branches, other names registered at the same address, name-only matches.

The restaurant's address or URL city decides which data source is queried; with neither
known it assumes your saved location's region, then the default region (Santa Clara County).

## Privacy

Requests go only to the four government open-data APIs above (restaurant name,
and coordinates/ZIP of the *restaurant* when known). Your saved location stays in
local extension storage and is never sent anywhere.

## Development

```
node --test test/unit.js                      # offline: URLs, names, addresses, matching
node test/live.js [scc|nyc|chicago|austin]    # expected matches against the live APIs
node test/e2e.js                              # real headless Firefox + fixture pages; screenshots in test/out/
npx web-ext@7 lint --ignore-files "test/**"   # (latest web-ext needs Node 20+)
```

`test/e2e.js` needs `firefox`, `geckodriver`, and `zip` on the PATH. DoorDash blocks
automated access, so tests can't run against it. The home-page card fixture copies a
real card's structure (Dec 2026); the store-page fixtures are modelled on public
descriptions, so check a real page after changing how those are read.

Site detection (`src/content/sites.js`) keys off store-URL shapes and a few test-id
attributes rather than CSS classes, with a fallback that recognizes a card by its
shape. If a site changes its URLs or markers, that file is the place to update.
