# UI scan — current frontend (input for the illustrated map mockup)

> **Status:** snapshot of `dev` at `ca63d66` (30 Nov 2026), written for the mockup
> "Illustrated 3D map". Informative, not binding: the binding documents stay
> [`design.md`](design.md) (look), [`app_screens.md`](app_screens.md) (screens, state, texts) and
> [`architecture.md`](architecture.md) (D5, O27). Nothing in `web/` was changed for this scan.

## 1. Stack and build

| Topic | Today | Where |
|---|---|---|
| Framework | React 19.3 + TypeScript 6.0, function components and hooks only | `web/package.json` |
| Bundler | Vite 8.3 (`@vitejs/plugin-react`), static SPA build to `web/dist/` | `web/vite.config.ts` |
| Map library | **MapLibre GL JS 6.19.0** (pinned, exact), lazy-loaded via `import()`; worker URL passed explicitly | `web/src/components/MapView.tsx` |
| Styling | one hand-written stylesheet with CSS custom properties (≈ 42 KB), no CSS framework, no CSS-in-JS | `web/src/index.css` |
| State | React context + `useReducer` (`StoreProvider`); profile and places in the URL hash and `localStorage`; server data through providers (`RefsProvider`, `FitProvider`, `ListingsProvider`) with debounce, abort and a small cache | `web/src/state/`, `web/src/remote/` |
| Routing | no router library: mode comes from the path (`/` = Find, `/check` = Check) via `pushState`/`popstate`; profile in the hash via `replaceState` | `web/src/state/store.tsx` |
| i18n | own provider, `en.ts` primary, `de.ts` typed against it | `web/src/i18n/` |
| Tests | Playwright (desktop + mobile project, fixture mode), `node --test` for pure modules | `web/tests/`, `web/src/**/*.test.ts` |
| Hosting | Cloudflare Workers static assets, SPA fallback for unknown paths | `web/wrangler.jsonc` |
| Node | 24 (`.nvmrc`), engines `>=22.12` | |

**Run locally** (from `web/`): `npm ci`, then `VITE_API_FIXTURES=1 npm run dev` (sample data in the
browser) or `npm run dev` (proxies `/api` to the API of `make up` on port 8000). Checks:
`npm run lint && npm run build && npm run test:e2e`.

**Build-time config** (`web/src/config.ts`): `VITE_BUILD_SHA`, `VITE_API_BASE`,
`VITE_API_FIXTURES`, `VITE_BASEMAP_STYLE` (must be on our own origin).

## 2. Components and data flow

### 2.1 Tree (real files)

```
main.tsx → App.tsx
└── I18nProvider › ToastProvider › RefsProvider › StoreProvider › FitProvider › ListingsProvider
    └── Shell (App.tsx)                     breakpoints S < 768 · M 768–1199 · L ≥ 1200 (hooks.ts)
        ├── Header.tsx                      wordmark, Find|Check, AddressSearch.tsx, Sample data, DE, About
        ├── StatusBanner.tsx                API errors, 429 countdown
        ├── layout
        │   ├── ProfilePanel.tsx            L: left column · M: drawer · S: sheet tab
        │   │   └── ProgrammePicker.tsx, mode toggles, destinations, personas
        │   ├── MapArea.tsx                 Find/Check-aware wrapper: cells, markers, popups, legend
        │   │   └── MapView.tsx (lazy)      MapLibre, knows nothing about Find or Check
        │   ├── FindResults.tsx             AreaCard ×3 (Reasons.tsx, FitBadge.tsx), Listings.tsx
        │   ├── CheckResults.tsx            PlaceCard.tsx ×1–3, CompareView.tsx (from 2 places)
        │   └── SidePanels.tsx              foldable left/right columns (edge buttons)
        └── BottomSheet.tsx                 S only: tabs Results / Profile, snaps peek · half · full
```

Shared leaves: `Minutes.tsx` (every travel time), `DataNote.tsx` (data date and sources),
`AboutDialog.tsx`, `Toast.tsx`, `ListingFilters.tsx`.

### 2.2 Find and Check today

- **Find** (`/`): one `POST /api/fit` per profile change (debounced, aborted, cached by profile
  key, `remote/fit.tsx`). The map draws every returned cell as a 100 m square; the right column
  lists the three best areas with 2–4 reasons and "Check here". Area names sit on the map as DOM
  markers (`kind: 'label'`). The WG listings list and its markers are part of Find.
- **Check** (`/check`): a click on the map (or an address hit) drops pin A/B/C (max 3). Per pin
  one `POST /api/cell/{id}` (`remote/cells.ts`); the place card shows the fit, the rank
  ("better than x % of places", computed in the browser from the fit response), the trips table
  and the rent input. From two places `CompareView` adds a comparison.
- **Live routes** are drawn only for a selected listing (`POST /api/route`, one walk or bike line
  per trip), as a solid ink line with a white casing.

### 2.3 API endpoints used (`web/src/api/client.ts`)

| Call | Method + path | Used for |
|---|---|---|
| `meta` | `GET /meta` | run id, data dates, modes |
| `destinationTypes`, `campusSites`, `programmes`, `personas`, `labelDestinations` | `GET /destination-types`, `/campus-sites`, `/programmes`, `/personas`, `/label-destinations` | reference data on load (`remote/refs.tsx`) |
| `searchAddresses` | `POST /addresses/search` `{q}` | header search (POST so the address never lands in a log) |
| `fit` | `POST /fit` (profile) | Find heatmap, top 3 areas, rank in Check |
| `cell` | `POST /cell/{cell_id}` (profile) | Check place card |
| `place` | `POST /place` `{point, profile}` | exact times from a point (listings, pins) |
| `route` | `POST /route` `{origin, destination_id, mode}` | one walk/bike `RouteFeature` line |
| `listings` | `POST /listings/fit` (profile) | WG listings with the fit of their cell |

All paths are below `API_BASE` (`/api` in dev). In fixture mode
`src/api/fixtures/transport.ts` answers the same calls in the browser from
`fixtures/tuebingen.json` (463 KB, generated by `scripts/make-fixtures.ts`).

### 2.4 Shape of the cell fits

```ts
// FitResponse (src/api/types.ts)
{ run_id: string,
  areas: Area[],                                   // top areas: name, fit, best_cell_id, reasons[]
  cells: Record<cell_id, [fit: number | null, populated: 0 | 1]> }
```

- `cell_id` is the Zensus 100 m id in EPSG:3035 (e.g. `CRS3035RES100mN2803800E4205600`). The
  frontend has **no cell geometry from the API**: `src/geo/laea.ts` rebuilds each square
  (`cellRing`, `cellCentre`, `cellIdAt`) from the id. Fits are integers 0–100 or `null`
  ("no data", drawn hatched).
- `MapView` turns the record into a GeoJSON `FeatureCollection` of polygons
  (`properties: {id, fit, outline}`) and `setData`s one source; ≈ a few thousand cells for the city.
- For a soft heatmap the same record can feed cell **centres** as points (MapLibre `heatmap` layer
  or a canvas raster) without any API change.

## 3. Design tokens and map style

### 3.1 Tokens (`web/src/index.css`, design *Atelier*, `design.md` v0.1)

| Group | Values |
|---|---|
| Colour | `--paper #FFFFFF`, `--wash #F1F1EF`, `--ink #111111`, `--grey-1 #555555`, `--grey-2 #666666`, `--rule #D4D4D2`, `--alert #A4161A` |
| Fit ramp | 7 grey steps `#EFEFEF` → `#1C1C1C` (`--fit-0` … `--fit-6`), cell opacity 0.85 in `MapView` (design.md says 0.72), no-data hatch 6 px 45° `#666666` |
| Fonts | text `Host Grotesk` 400/600, numbers/labels `IBM Plex Mono` 400/600; WOFF2 self-hosted in `public/fonts/` with OFL files |
| Type scale | micro 11, small 13, body 16, title 24, figure 64, fit 160 (96 on phones) |
| Space | 4, 8, 12, 16, 24, 32, 48, 96 px (`--s-1` … `--s-8`) |
| Radius | 0 everywhere (R2); exception in code: `.poi-dot` is a 12 px circle |
| Shadows | none (R1); MapLibre popups reset to `box-shadow: none` |
| Motion | `--motion: 150ms`, opacity/position only |

### 3.2 Map style

- **Basemap source (D5, still open; N18):** no tile host. `public/basemap/style.json` draws one
  GeoJSON source `public/basemap/tuebingen.geojson` (4.5 MB, 21,017 features, OSM 27 Nov 2026:
  roads, rail, water, waterways, forest, green; **no buildings, no labels, no footpaths**) on our
  own origin. No glyphs or sprites are loaded; all text on the map is DOM markers.
- **Layer order (bottom → top):** `background` (wash) · `green` · `forest` · `water` · `waterway`
  · `rail` (dashed) · `road-casing-minor` · `road-casing-major` · `road-fill-minor` ·
  `road-fill-major` · *added by `MapView`:* `university-fill` · `university-fill-active` ·
  `cells-fill` · `cells-nodata` (pattern) · `cells-line` · `cells-outline` · `university-line` ·
  `university-line-active` · `routes-casing` · `routes-line` · *DOM:* area labels, rank/pin/listing
  markers, POI markers, popups.
- **Camera:** top-down only. `dragRotate: false`, `pitchWithRotate: false`, touch rotation off,
  zoom 11–17. No terrain, no hillshade, no 3D layers.
- **Attribution:** DOM line bottom right: "© OpenStreetMap contributors · naldo timetable ·
  Zensus 2022" (MapLibre's own control is off).

## 4. What an illustrated 3D look can reuse

| Reusable as is | How |
|---|---|
| MapLibre 6.19 | supports `terrain` (raster-dem), `hillshade`, `fill-extrusion`, `fill-pattern`, `line-dasharray`, `heatmap`, custom layers, pitch/bearing; no new map dependency needed |
| `geo/laea.ts` | cell id ↔ square/centre; works for any rendering of the fits |
| `api/client.ts` + `api/types.ts` + fixtures transport | same data in a mockup: `makeApi(fixtureTransport)` or HTTP |
| `public/basemap/tuebingen.geojson`, `university.geojson` | water, forest, green, roads, rail and campus buildings in our own files; can be restyled in warm colours |
| `scripts/make-basemap.py`, `make-university.py` + the osmium recipe in `public/basemap/README.md` | template for a richer extract (buildings, trees) from the Geofabrik PBF we already download |
| Profile/fit logic (`state/`, `remote/`, `logic/`) | unchanged; a new look only replaces the presentation layer |

## 5. What is missing for the illustrated look

- **Terrain:** no DEM anywhere in the frontend. Needs a raster-dem source (hosted Terrarium/
  Mapterhorn tiles at runtime, or a self-hosted extract from LGL BW DGM / Copernicus).
- **Buildings:** the basemap leaves them out; only university footprints exist (214). A full
  Tübingen building layer is ≈ 30–40 k footprints; as GeoJSON several MB, so vector tiles or a
  heavily simplified extract are needed.
- **Trees:** no `natural=tree` points, no tree sprites; forest is a flat fill.
- **Labels:** no glyphs; place names are DOM markers, which do not follow terrain or pitch well.
- **Soft heatmap:** cells are hard squares; a watercolour wash needs points + `heatmap` layer, a
  blurred raster, or a custom layer.
- **Design permission:** warm colours, rounded floating cards and shadows break `design.md`
  R1 (no shadows/glass), R2 (radius 0) and R5 (one ink, no accent). A mockup can explore this;
  adopting it in `web/` needs a team decision that replaces or amends O27.

## 6. Risks

| Risk | Detail | Mitigation |
|---|---|---|
| **Privacy / D5** | OpenFreeMap or Mapterhorn tiles at runtime send the student's IP and viewed area to a third party; `web/AGENTS.md` forbids any tile host in the app, A6 / root rule 9 | keep hosted tiles to a mockup outside `web/`; for production, self-host the DEM and vector tiles (N18) |
| **Licences** | OSM ODbL (attribution), Mapterhorn (attribution per source; for BW includes LGL data), LGL BW DGM under *Datenlizenz Deutschland – Namensnennung 2.0*, OpenFreeMap/OpenMapTiles (attribution) | visible attribution line naming every source |
| **Keys** | none needed for OpenFreeMap or Mapterhorn; do not add keyed providers | — |
| **Performance** | terrain + hillshade + 3D extrusions + symbol trees at pitch 60° multiply tile and draw cost; the 4.5 MB GeoJSON basemap is parsed in the browser already | cap zoom range and tree density, toggle 3D off, use vector tiles not GeoJSON for buildings |
| **Mobile** | the app already uses a bottom sheet at S; pitch gestures conflict with sheet drags; in a headless 390 px run (Playwright, 30 Nov 2026) the visible map area above the sheet stayed blank after 8 s, not checked on a real phone | test on a device; offer "Flat" as the default on weak devices (`prefers-reduced-motion`, low `deviceMemory`) |
| **Accessibility** | pitched 3D maps hide cells behind hills; colour wash must not be the only cue | keep the lists (areas, place cards) as the full alternative; fit always as a number |
| **Consistency** | two looks in one repo drift | mockup lives in its own folder and is never deployed |

## 7. Screens today

Screenshots taken with Playwright in fixture mode (`VITE_API_FIXTURES=1 npm run dev`,
30 Nov 2026, side columns folded as on first load).

| Find, desktop 1440 × 900 | Check with pin A, desktop | Find, phone 390 × 844 |
|---|---|---|
| ![Find desktop](ui_scan/find-desktop.png) | ![Check desktop](ui_scan/check-desktop.png) | ![Find mobile](ui_scan/find-mobile.png) |

Sketch of the desktop layout with columns open (as in `app_screens.md` §1.1):

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ reach  [FIND|CHECK]  ____search an address____        SAMPLE DATA  DE  About │
├────────────────┬───────────────────────────────────────────┬─────────────────┤
│ PROFILE        │ [GRID]                                 +− │ BEST AREAS      │
│ programme ▾    │                                           │ 01 Wanne     87 │
│ walk bike bus  │     grey 100 m squares by fit             │    reasons …    │
│ destinations   │     DOM labels for areas, WG markers      │ 02 …            │
│  ●●●○ …        │                                           │ 03 …            │
│                │ ┌Fit for you──────┐                       │ listings …      │
│                │ │▢▢▢▢▢▢▢  ▨ none  │  © OSM · naldo · Zensus│ data note       │
└────────────────┴───────────────────────────────────────────┴─────────────────┘
```
