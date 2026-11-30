# Mockup: illustrated 3D map

A design exploration for reach: Tübingen as a hand-drawn, slightly watercoloured landscape in an
oblique bird's-eye view, with *Find* and *Check* drawn in the same style. **A mockup, never
deployed.** It lives outside `web/` on purpose: its look breaks the *Atelier* rules R1, R2 and R5
of [`docs/design.md`](../../docs/design.md) (shadows, rounded cards, colour), and adopting any of it
would need a team decision that amends O27. Input: [`docs/ui_scan.md`](../../docs/ui_scan.md).

| Find, illustrated 3D | Check with route | Flat |
|---|---|---|
| ![Find 3D](screenshots/find-3d.jpg) | ![Check](screenshots/check-3d-route.jpg) | ![Flat](screenshots/find-flat.jpg) |

## Start

From the repository root, once (needs the Geofabrik extract of the pipeline's `acquire` stage and
the `osmium` CLI):

```sh
uv run --package reach-pipeline python mockups/illustrated-map/scripts/make_data.py \
  --pbf data/raw/<run_id>/osm/tuebingen-regbez-latest.osm.pbf
```

Then:

```sh
cd mockups/illustrated-map
npm ci
npm run dev          # http://localhost:5180
```

| Command | What it does |
|---|---|
| `npm test` | unit tests of the mock model (`src/mock.test.ts`, `node --test`) |
| `npm run build` | type check + static build into `dist/` (not deployed) |
| `npm run screenshots` | the four PR screenshots into `screenshots/` (dev server must run) |

URL parameters: `?view=3d|flat`, `?mode=find|check`, `?pin=<lon>,<lat>` (drops a Check pin).
`MOCKUP_PORT` and `API_PORT` change the ports.

If a local API from `make up` answers `POST /api/fit` within 1.5 s, the wash uses its cell fits and
the card says "Live fit · mock times". Today the API serves only `/health` (S1.10 is open), so the
mockup runs on mock data and the card says "Mock data".

## What it shows

- **Look:** paper ground with grain (CSS overlay, `mix-blend-mode: multiply`), muted watercolour
  land cover (seamless canvas textures as `fill-pattern`), the Neckar in grey-blue with a soft
  rim, light roads with a darker casing, cream houses with warm red to grey roofs, "lollipop"
  trees drawn on canvas, a warm hillshade under the roads, fog that fades into the paper.
- **Relief:** 3D terrain at exaggeration 2.0 (Tübingen has about 150 m of relief); buildings are
  drawn 1.5× taller so they still read. Gabled roofs are faked with two stacked slabs shrunk
  across the short axis, which reads as a pitched roof at an angle.
- **Find:** fit as a watercolour glaze from almost transparent to petrol (`#2F7F8A` → `#26476B`),
  opacity capped at 0.42 so the relief always shows; the three top areas as diagonal hatching with
  a dashed outline, each with 2–4 reasons in the card; hover shows the fit and two trip times.
- **Check:** click the map → pin, fit, "better than x % of places", trips per destination, bike
  climb with a mini elevation profile ("↑ 143 m to Morgenstelle by bike"), the route as a dotted
  line draped on the relief, a big "13 min to Morgenstelle".
- **Legend card** (Felt-like, top left; a bottom sheet under 640 px): layer toggles for top areas,
  campus, bike climbs > 40 m, bus lines and the fit wash.
- **Camera:** pitch 62°, bearing −24° (the Neckar runs across the city, the hills behind);
  "Illustrated 3D / Flat" toggle with eased camera moves; "Orbit" turns the view slowly and stops
  on any input. Devices with < 4 GB memory or < 4 cores start flat; `prefers-reduced-motion`
  turns off camera animation and orbit.

## What is fake

Everything in [`src/mock.ts`](src/mock.ts) (marked at the top of the file):

- **Travel times:** straight-line distance × 1.3 ÷ a fixed speed per mode (walk 80, bike 250,
  bus 330 m/min + 6 min wait); not Valhalla or OpenTripPlanner, no timetable, no trip window.
- **Climbs and the route:** an illustrative curve, not a routed path; the climb is summed along
  that curve from the elevation grid.
- **Fit:** exponential decay after 10 min per destination, weights 0.38 Morgenstelle, 0.24 Tal,
  0.18 Mensa, 0.20 Hbf, plus ±4 deterministic noise. Not the fit of `docs/methodology.md`.
- **Student profile:** one fixed example (biology, Morgenstelle and Tal).
- **Top areas:** nine hand-placed district centres; an area's fit is the mean of the better half of
  its cells within 520 m; the zone is the smoothed hull of its good cells.

Real: the map data (OSM), the elevation (Mapterhorn), the campus and Mensa points (read from
`config/campus.yaml`), the station (OSM), the Zensus cell ids (shared `web/src/geo/laea.ts`).

## Data and licences

| Data | Source | Licence / attribution |
|---|---|---|
| Land cover, water, roads, rail, buildings, trees, bus routes | OpenStreetMap via the Geofabrik extract the pipeline already downloads; clipped with `osmium`, no Overpass | © OpenStreetMap contributors, ODbL |
| Elevation (terrain, hillshade, climbs) | [Mapterhorn](https://mapterhorn.com) Terrarium tiles, z8–12, fetched once by the script and cached in `public/data/dem/` | © Mapterhorn; for Tübingen *DGM 1* and *DGM ALS_3 Baden-Württemberg*: LGL, www.lgl-bw.de, Datenlizenz Deutschland – Namensnennung 2.0; outside BW *Copernicus GLO-30* (DLR, Airbus; EU/ESA) |
| Fonts | Host Grotesk, IBM Plex Mono from `web/public/fonts/` (self-hosted) | SIL OFL 1.1 |

The attribution line on the map names all of them. No keys, no third-party request at runtime,
no tracking: the page loads only files from its own dev server (and `/api/fit` if a local API
runs). The script is the only thing that goes online (82 Mapterhorn tiles, about 7 MB, plus its
attribution list); Mapterhorn states the tile endpoint has no rate limit and allows caching.

`public/data/` is git-ignored and regenerated by the script: about 16 MB on disk (DEM 7 MB,
buildings 4.4 MB, base 3 MB, trees 1 MB, the rest < 0.5 MB). The JSON compresses to about 2 MB,
so a first load is about 9 MB. The script runs in about 25 s with a peak of 3.4 GB RAM on the
30 Nov extract.

## Known limits

- **Terrain artefact:** at some camera positions a few terrain tiles over the rail yard south-west
  of the Hbf render as stretched vertical stripes (draped textures smeared down the tile skirts).
  Not caused by the DEM (every tile decodes, zoom levels agree within 2 m), the fit wash, a single
  layer or source, fog, light, antialiasing, the 512/256 px tile size or `deltaZoom`; a minimal
  MapLibre page with the same tiles and camera does not show it. Cause not found; the default
  camera avoids it.
- Roofs are stepped slabs, not true gables; houses hide parts of the draped route line.
- Footways and farm tracks are left out to keep the data small; labels are DOM markers (no
  glyphs), so they do not collide or fade.
- `npm run build` copies the 16 MB of data into `dist/`; this is fine for a local preview only.
- Checked in headless Chromium (desktop 1440 × 900 and 390 × 844), not on a real phone or a weak
  laptop.

## Next steps

1. Decide in the team whether any of this look goes into `web/` (amend O27 / `design.md`), and
   which parts: relief and hillshade are the most useful for the bike-climb question.
2. Production data path for terrain under D5: build the DEM extract (or a PMTiles file) on the
   server from LGL DGM1 or Mapterhorn PMTiles, serve it from our own origin (N18).
3. Replace the mock with the real API once S1.10 is served: `POST /api/fit` for the wash,
   `POST /api/cell/{id}` and `POST /api/route` (Valhalla bike line with real elevation) for Check.
4. Find the terrain artefact (MapLibre issue with a minimal repro) before any production use.
5. True 3D houses and trees as a three.js custom layer, or the "Diorama" view (approach B):
   a terrain mesh from a heightmap with a painted texture, instanced trees, NPR shading. Not built
   here; noted as N36 in `docs/notes.md`.
