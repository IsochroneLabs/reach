# Notes — findings and open points

Points that are not (yet) part of [`architecture.md`](architecture.md) or
[`methodology.md`](methodology.md) but matter for the work. Each entry says why it matters and
what to do. Entries N1–N6 carry findings over from the archived project
(`archive/2026-11-21-planner`, `docs/notes.md`, `docs/validation_report.md`); they were measured
with Valhalla 3.9.1 on the Tübingen tiles of early November 2026.

---

## N1. Valhalla keeps memory per worker thread after large matrices

**Status:** open · **Origin:** archive N4, N12 · **Related:** architecture §6.4, §12, A4

Idle Valhalla uses ~54 MB. During large `costmatrix` requests its memory grows with the worker
threads and is not released: 2 threads → 2.7–3.0 GB peak during a full count incl. cycling, ~2.2 GB
idle afterwards; 1 thread → 1.4 GB peak (slower). Config options (`clear_reserved_memory`,
`max_cache_size`, `MALLOC_ARENA_MAX`) did not help; large cycling source sets reached 3.9–4.0 GiB.
**To do:** in the refresh, restart Valhalla after `travel_times` or run it with one thread;
measure on the server (S1.11, S3.1). Relevant for T1: a transit engine must fit next to this
under A4.

## N2. Elevation changes walking and cycling times

**Status:** settled (archive N5, V11) · **Related:** architecture §6.1, O2

With elevation in the tiles, Valhalla's `pedestrian` costing is slower uphill and on steep
downhill (`use_hills` does not change walking times) and `bicycle` is slower uphill and faster
downhill. Examples: Marktplatz → Schloss on foot 681 s up, 619 s back, 537 s flat (3.39 km/h);
Hauptbahnhof → Waldhäuser-Ost by bike 1,196 s up, 865 s down. Without slopes 3–4 % of the archive's
results changed, mostly on the hillsides north of the centre (Winkelwiese, Wanne,
Waldhäuser-Ost). This is the "Tübingen is hilly" effect the app shows; the test clip is built
without elevation, so its times differ from production.

## N3. Valhalla routes by cost, not time

**Status:** open, tolerated · **Origin:** archive N6, N16 · **Related:** V2

A faster walker can get a longer time to the same place: at 3.39 km/h Valhalla took the steps
Hackersteigle (363 s), from 4 km/h on it avoided them (919 s). Step and grade penalties are not
proportional to time, so the cheapest path changes with the speed or costing. **Consequence for
V2:** "bike ≤ walk" and similar comparisons cannot be exact; they are checked as shares with
warn/fail limits (archive: violating shares 0.3–6 % depending on the pair).

## N4. Use `costmatrix` for every matrix

**Status:** settled (archive N8) · **Related:** `config/valhalla.json`, architecture §6.4

With `select_optimal` Valhalla answers small requests with `timedistancematrix`, which misses
routes (e.g. wheelchair routes `/route` finds) and gave different times for 2.5 % of pairs than
the pipeline blocks. The algorithm can only be set in the service config, not per request.
`costmatrix` is also the source of the memory growth (N1).

## N5. Block matrices and one-source matrices rarely differ; check the effective config

**Status:** settled (archive N9, V10) · **Related:** V5

`costmatrix` times depend slightly on the request: block matrices were longer than one-source
matrices for ~0.02 % of the pairs within reach (by up to 95 s). Matrix vs. `/route`: median
deviation 0.5 s, 99.7 % within 5 s. A Valhalla container keeps the config it loaded at start (a
single-file bind mount keeps the old inode after `git checkout`): the service copies
`config/valhalla.json` at start and the pipeline compares the copy with the repository file.
Without `VALHALLA_URL` the pipeline stops instead of guessing a port (another project's Valhalla
once answered on `localhost:8002`).

## N6. Cell centroid as origin is robust

**Status:** settled (archive N1, V6) · **Related:** O1

A building-based origin (residential buildings, footprint-weighted medoid) moved origins by 22 m
(median, max 69 m) and changed ~2 % of results, in both directions. The centroid stays. A
`/locate` snap check (origins far from a walkable edge) was never built; worth adding to
`validate` if *Check* answers look wrong at the edge of town.

## N7. The census misses part of the students

**Status:** open · **Related:** A1, methodology §2, §8

Zensus 2022 counts main residences on 15 May 2022. Students registered elsewhere and buildings
finished after 2022 are missing from the populated cells; address cells (A1) cover new buildings
for *Check*, not for the ranking. The rent grid excludes student halls (*ohne Wohnheime*), so halls of
the Studierendenwerk never get a rent value. **To do:** state both limits in the app; consider
listing the halls as information (no scraping; only an openly licensed list).

## N8. Campus sites and programmes need a check by students

**Status:** open · **Related:** `config/campus.yaml`, V3

The programme → site table and the site coordinates are drafts from general knowledge (the site
of Data Science / Machine Learning is a placeholder). **To do:** the team checks the whole file
against the university's own information (S1.6); the pipeline checks that
every site matches an OSM feature within a tolerance and is routable (V3).

## N9. OSM edits only by hand

**Status:** rule · **Origin:** archive `osm_tagging.md` §6, V2

Gaps found in validation (missing climbing gym, untagged Mensa) can be fixed in OSM by a team
member who knows the place, one feature at a time, following the automated-edits code of conduct.
Never copy lists from websites without a compatible licence. Changes reach the pipeline with the
next Geofabrik extract and `make refresh`.

## N10. Geofabrik moved the Regierungsbezirk extracts

**Status:** settled (21 Nov 2026) · **Related:** `config/config.yaml` `sources.osm`, acquire

The extract URL `…/baden-wuerttemberg/tuebingen-regbez-latest.osm.pbf` redirects to a 404 since
Geofabrik moved the Regierungsbezirk extracts into subfolders. The config now uses
`…/baden-wuerttemberg/tuebingen-regbez/tuebingen-regbez-latest.osm.pbf` (and `.md5`), checked on
21 Nov 2026. If acquire fails with HTTP 404 again, look up the current path on the Geofabrik index
page and update `sources.osm` (never fall back to Overpass, AGENTS.md rule 8).

## N11. validate peaks at ~2.6 GB during the OSM clip

**Status:** open · **Related:** A4, D1, N1

On the test clip (21 Nov 2026, M4 Pro) `validate` reached a peak RSS of 2,580 MB; it comes from
`osmium extract` over the regional PBF (memory grows with the highest node id, not the file
size). The whole test-clip refresh took 35 s. On 23 Nov 2026 (same machine, fresh downloads)
`validate` peaked at **3,629 MB** on the test clip and **3,778 MB** with `config/config.yaml`
(whole city): the peak varies by about 1 GB between runs and barely depends on the area, so plan
with ~4 GB for this stage. **To do:** measure the city run on the server
(S1.11) and keep the stage sequential with Valhalla and the transit engine (A4).

## N12. The preview environment's Cloudflare token is usable from every branch

**Status:** accepted (22 Nov 2026), replaced by N44 (7 Dec 2026: previews get their own
Cloudflare account before the first production deploy) · **Related:** docs/deployment.md,
`ci.yml` `preview`

PR previews need `CLOUDFLARE_API_TOKEN` in the GitHub environment `preview`, which has no branch
restriction. A workflow edited on any branch of this repository can read it, and the token can
also deploy the production Worker. Fork PRs get no secrets. Accepted for a three-person team with
write access; alternatives if that changes: required reviewers on `preview` (blocks every preview)
or Cloudflare's Git integration instead of the token.

## N13. The first Cloudflare preview may need an existing Worker

**Status:** open · **Related:** S0.5, S0.6

`wrangler preview` creates a Preview "under the same Worker". Whether it creates the Worker
`reach` when it does not exist yet is not documented. If the first PR preview fails with a
"not found" error, a team member creates the Worker in the dashboard (Workers & Pages → Create →
Hello World, name `reach`); the v0.1.0 deploy then replaces its content.


## N14. The naldo GTFS feed ends on 12 Dec 2026

**Status:** open · **Related:** S1.6, S1.11, V3, risk "feed expiring"

The feed downloaded on 23 Nov 2026 from the URL in `config/config.yaml` has
`feed_end_date` 20261212 (`feed_info.txt`, version 20261011); the last `calendar.txt` end date is
the same. After 12 Dec no reference date per trip window can be found, so V3 fails and the first
production data and v0.2.0 (target 14 Dec) need a newer feed. **To do:** check early December
whether NVBW has published the timetable from 13 Dec 2026; if not, decide how to label or pin an
older feed before S1.11. First seen in the T1 spike (PR #79).

## N15. D1–D4: research and recommendation (S1.2, 23 Nov 2026)

**Status:** decided 23 Nov 2026 — **not** as recommended below: the team runs reach on Konstantin's
16 GB home server (x86_64 Linux, free), so the budget allows an own domain and the Cloudflare Tunnel
(architecture O18–O21). The research below stays as the record of the alternatives. · **Related:** D1–D4, architecture §11–§13,
docs/deployment.md, A4, N11

**Constraints.** 8 GB RAM (A4: `validate` peaks at ≈ 3.8 GB, N11; Valhalla 1.4–3 GB during
matrices; OTP 0.9–1.35 GB; PostGIS ≈ 0.5 GB; API ≈ 0.2 GB, run one after the other); **20 € in
total**; server needed from S1.5 (7 Dec 2026) until grading (after 22 Jan 2027); no public ports
for PostGIS, Valhalla or OTP (rule 10); no manual deploys.

**D1 server.**

| Option | Facts found | Fit |
|---|---|---|
| bwCloud (state cloud for BW universities) | Students get the free *Basic* entitlement: up to 1 VM, 1 vCPU, **1 GB RAM**, 50 GB (Ulm, KIT, Stuttgart describe the same `tiny_1` flavour). More resources only inside a project owned by a staff member of an organisational unit (KIT). Gen2 ended 15 Sep 2026 (Gen3 now). | ✗ as students; ✓ only if the course supervisor opens a project with ≥ 8 GB |
| Hetzner Cloud CX33 | 4 vCPU (shared), **8 GB**, 80 GB SSD, 20 TB traffic; about **8.49–8.99 € / month excl. VAT** after the 2026 price increases (third-party trackers, June–Nov 2026); hourly billing with a monthly cap; sometimes shown as "currently not available" on the website while orderable in the Console. Primary IPv4 is billed extra (small amount, **[VERIFY]** in the Console). | ✓ 7 Dec – 31 Jan ≈ 1.8 months ≈ 18–19 € incl. 19 % VAT: fits, but leaves almost no room |
| Hetzner CAX21 (Arm) | 4 vCPU, 8 GB, ≈ 10.49–10.99 € / month excl. VAT | ✗ dearer; Arm images needed for OTP/Valhalla |

**Recommendation D1:** Hetzner CX33 in Falkenstein or Nuremberg, booked by a team member when S1.5
starts and deleted right after grading. In parallel, ask the supervisor once whether a bwCloud
project with 8 GB is possible (free); switch only if the answer comes before 7 Dec.

**D2 backend access and deploy.** A named Cloudflare Tunnel (`cloudflared`, no inbound port at
all, SSH for deploys also through the tunnel with an Access service token) needs **a domain whose
DNS is on Cloudflare**; quick tunnels (`trycloudflare.com`) are documented as testing only, with
no uptime guarantee and a URL that changes on restart. Caddy on 443 gets a Let's Encrypt
certificate automatically and needs only ports 22 and 443; GitHub Actions deploy over SSH with a
dedicated key (hosted runners have no fixed IPs, so port 22 stays open: key-only login, no root,
fail2ban).

**D3 domain.** Own domain: Cloudflare Registrar sells at registry cost (≈ 10 € / year for `.com`,
**[VERIFY]**; `.de` support not confirmed). Without a domain: frontend on
`reach.<subdomain>.workers.dev` (already in S0.5), API on `<server-ip>.sslip.io` with Caddy's
certificate. Whether `sslip.io` is on the Public Suffix List (it decides Let's Encrypt's
per-domain limit of 50 certificates per 7 days) was not confirmed; Caddy keeps the certificate on
the volume, so we need only one per 90 days. Fallback if Let's Encrypt refuses: ZeroSSL, which
Caddy also tries automatically.

**Recommendation D2 + D3 (within 20 €):** Caddy on 443 + SSH deploy, free hostnames
(`workers.dev` + `sslip.io`). If the team accepts ≈ 10 € more, the better setup is an own domain
on Cloudflare + Tunnel (no open ports, same-site URLs); switching later changes only
`compose.prod.yaml`, the secrets and `VITE_API_BASE`.

**D4 frontend–API wiring.** API base URL at build time (`VITE_API_BASE`, already in S0.5):
production build → production API; **previews → the production API, read-only by design** (all
endpoints are GET or a stateless `POST /api/fit`; nothing personal is stored, rule 9), so a
preview shows real data. CORS: exact production origin plus a regex for this account's preview
hosts (`https://[a-z0-9-]+-reach\.<subdomain>\.workers\.dev`, Starlette `allow_origin_regex`);
`localhost:5173` for development. Playwright in CI keeps using API fixtures. Until the server
exists, previews show "API not deployed yet" (S0.5).

**Sources (checked 23 Nov 2026):** bwCloud quotas:
[Uni Ulm](https://www.uni-ulm.de/en/einrichtungen/kiz/service-catalogue/server-data/bwcloud/),
[KIT SCC](https://www.scc.kit.edu/en/services/bwcloud-os.php),
[Uni Stuttgart TIK](https://www.tik.uni-stuttgart.de/dienste-a-z/bwCloud/),
[Uni Freiburg (Basic/Extended)](https://rz.uni-freiburg.de/rz/aktuell/entw-bwcloud) · Hetzner
prices and availability (third-party, own pages not loadable):
[trackvps](https://trackvps.com/hetzner-price-increase),
[Better Stack](https://betterstack.com/community/guides/web-servers/hetzner-cloud-review/),
[Northflank](https://northflank.com/blog/hetzner-cloud-server-price-increases) · Cloudflare
Tunnel: [quick tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/),
[hostname routing](https://developers.cloudflare.com/changelog/post/2025-09-18-tunnel-hostname-routing/)
· [Cloudflare Registrar](https://www.cloudflare.com/products/registrar/),
[TLD policies](https://www.cloudflare.com/tld-policies) ·
[Let's Encrypt rate limits](https://letsencrypt.org/docs/rate-limits/).
**To do:** the team decides; then record D1–D4 in `architecture.md` and finish the runbook in
`docs/deployment.md` (plan S1.2), and a team member books the server for S1.5.
## N16. Product v1.1 needs follow-ups in methodology, architecture and the API proposal

**Status:** open · **Related:** `docs/product.md` v1.1, M1, M4, M7, S1.4, O-decisions on the Juju
docs stack (PRs #83–#86)

Product v1.1 (24 Nov 2026) replaces U1–U3 with the modes *Find* and *Check*, opens on a map with a
default profile instead of an onboarding questionnaire, takes rent as a per-listing input and puts
English first. `methodology.md`, `architecture.md` and `data_contract.md` were left unchanged in
that branch, because they need an explicit yes (AGENTS.md) and are being rewritten on the Juju
docs stack, which is not in `dev` yet. **To do** when the stack reaches `dev`:

1. `POST /api/fit`: make `programme` optional; without it the API uses the default campus mix.
   **Open:** which sites, which weights (equal, or by number of students).
2. Wording: "onboarding" → "profile panel" (methodology §6 step 1, M7; data contract
   `destination_types`), "U2" → "*Check*" (methodology §2, architecture §3 and §5, data contract
   live route), "U1–U3" → "*Find* and *Check*".
3. Rank in the city ("better than 80 % of places for your profile"): computed in the browser from
   the cell fits `POST /api/fit` already returns; decide whether against populated cells only or
   also address cells.
4. Rent: the listing rent stays in the browser and never enters the fit (M4 settled that way).
   **Open:** keep the Zensus rent grid as a reference in *Check* ("average here: €11/m², without
   student halls", N7) or drop the source `zensus_rent`, the column `cells.rent_eur_m2` and its
   validation.


## N17. The web app needs five additions to the S1.4 API proposal (for Juju)

**Status:** open, used as PROPOSED in the web fixtures · **Related:** S1.4, S1.10, N16,
`docs/app_screens.md` §9, `web/src/api/types.ts`

The app of S2.2–S2.6 is built against the S1.4 proposal on `docs/juju-fit-formula`. Where it
needed more, the fixtures (`web/src/api/fixtures/`) answer with the shapes below, marked PROPOSED
in `web/src/api/types.ts`. Neither `data_contract.md` nor Juju's branches are changed; when the
API is built, take, change or reject each point and the app follows.

1. **Data date and trip windows: `GET /api/meta`** → `{run_id, sources: [{source, date,
   valid_to?}], trip_windows: [{trip_window, weekday, time, kind, direction, reference_date}],
   bounds: [[w, s], [e, n]], modes: [mode]}`. Every result block shows the data date; every time
   shows its trip window (product: "every number can be explained").
2. **Populated flag per cell:** `cells` in `POST /api/fit` as `{cell_id: [fit, weekly_min,
   populated]}` (`populated` 1/0), so the browser computes the rank in the city against populated
   cells only (A1, N16 point 3). Cells with no fit carry `null`.
3. **Address search via POST:** `POST /api/addresses/search {q}` instead of
   `GET /api/addresses?q=`, so a listing address never lands in an access log (rule 9).
4. **`programme` optional** in `POST /api/fit` and `POST /api/cell/{id}`: absent or null = the
   default campus mix `campus.default_mix` in `config/campus.yaml` (Tal + Morgenstelle, equal;
   decided 24 Nov 2026). `GET /api/campus-sites` adds `default_share` per site, so the app can
   say which sites the mix uses.
5. **Lists the app shows:** `GET /api/programmes` → `[{programme, label: {en, de}, sites}]` and
   `GET /api/personas` → `[{persona, label: {en, de}, profile}]` (from `config/campus.yaml` and
   `config/personas.yaml`). Without them the app would have to copy YAML into the bundle.

6. **Destination labels (F2.5, extension plan; added 27 Nov 2026):** `GET /api/destination-types`
   adds `labels: [{label, kind: brand|group|category, name: {en, de}, destinations}]`; the fit
   profile adds `labels: {grocery: [label]}` (favourite supermarkets: the grocery term is the
   nearest of the chosen brands and groups, QF3) and takes sport and hobby categories as their own
   keys in `destinations` (`"sport:tennis": {importance, fine_time_min}`, never in the weekly time,
   QF4); `sport` and `hobby` are containers and never a term themselves. `GET
   /api/label-destinations` → `[{destination_id, destination_type, labels, name, point}]` draws
   the chosen places on the map. The fixtures replace `gym`, `climbing`, `swimming`,
   `sports_club` and `music` with `sport`/`hobby` categories (methodology v1.3-draft §3);
   `config/personas.yaml` still uses the old types until S1.6 changes `destination_types`.

Also used by *Check*, smaller: `POST /api/cell/{id}` adds `weekly_min`, `populated` and
`fit_parts: [{destination_type, minutes, mode, score, weight, share}]` (share of the fit per
destination for the trips table), and `legs` of a transit trip carry `first_stop`, `first_route`,
`walk_only` and, in the night window, `last_departure`. The fixture fit follows the methodology §6
proposal (0.9 at the fine time, 0.1 at twice the fine time); it imitates the API and is never used
with a real API.

## N18. Basemap (D5): self-hosted vector tiles — proposal for a new O-decision

**Status:** implemented for the demo on 27 Nov 2026 as a self-hosted GeoJSON; the O-number and
Rico's yes for the vector-tile build are still open ·
**Related:** D5, A6, `docs/app_screens.md` §5.1, decided in principle 24 Nov 2026

**Demo implementation (27 Nov 2026, Juju's request):** `web/public/basemap/` ships a 4.5 MB
simplified GeoJSON of roads, water, green spaces and rail (21,017 features) from the 27 Nov OSM
extract, plus a hand-written monochrome MapLibre style; `MapView` loads `/basemap/style.json` when
`VITE_BASEMAP_STYLE` is empty. No tile host, no glyphs, no new npm package; the file is public OSM
data, not pipeline data. Limits: no buildings, footpaths or labels, one file for the city instead
of tiles. The vector-tile build below stays the production target.

**Proposal (O-number on acceptance):** The basemap is a vector-tile extract of public
OpenStreetMap data for the routing area (z ≤ 15), built in CI from a public Protomaps build and
served from **our own origin** with the frontend, with a small hand-written style and self-hosted
glyphs (Noto Sans, OFL). No tile host, font CDN or other third party sees a request from the
student (A6). **Narrow exception** to "data never passes through GitHub or Cloudflare": it covers
only public OSM basemap tiles, built in CI, without any user data; pipeline data stays on the
server as before.

**Checked on 24 Nov 2026 (Cloudflare docs):**
- Workers Static Assets: at most **25 MiB per file**, **20,000 files** per Worker version on the
  free plan (100,000 paid). Requests to static assets are free.
- Static assets **do not answer HTTP Range requests**: a `Range` request gets `200` with the full
  file, no `206` (developers.cloudflare.com/workers/static-assets/billing-and-limitations/). A
  single `.pmtiles` file read by the `pmtiles` library therefore does not work from `dist/`.

**Consequence:** ship the extract **unpacked as `tiles/{z}/{x}/{y}.pbf`** files (expected a few
thousand files for Tübingen at z ≤ 15, below the 20,000 limit; size to be measured when the
extract is built), so no Range requests and no `pmtiles` package are needed. Alternatives: a Worker
with `run_worker_first` that cuts byte ranges (adds a Worker script; web/AGENTS.md forbids that
today), or R2 (another service). Until then the app shows a plain background
(`VITE_BASEMAP_STYLE` empty); `maplibre-gl` 6.19.0 is installed, `pmtiles` is **not**, because it
would be unused.

## N19. With the default profile the proposed fit hardly separates central areas

**Status:** observation on sample data, for the fit discussion (methodology §6, M1) ·
**Related:** S2.3, N17

On the web fixtures (modelled times, not routed) the default profile (no programme, walk + bike +
bus, campus very important, Mensa, supermarket and station important) gives area fits between
83 and 100; seven of ten areas score 97–100, so the *Find* map is almost one colour. Personas with
fewer modes spread much more (Lena, walk + bus: 52–98). Cause: with all modes the fastest mode is
usually the bike, and the proposal scores 0.9 at the fine time, so short trips saturate. To check
on real times in S1.10: whether the map needs a relative colour scale next to the absolute fit, or
whether the default fine times are too generous.

## N20. Daily WG-Gesucht crawl: permission pending, legal risk accepted for now

**Status:** decided 27 Nov 2026 (Juju: the crawl is allowed for the academic project; run it at a
low rate with the data minimisation of O24; the request of appendix A is still worth sending) · **Related:** architecture O24, methodology §8.1, `docs/extension_plan.md` §1 C1,
appendix A

The team chose the daily server crawl (QF1 = A, Juju, 26 Nov 2026). The WG-Gesucht AGB (read 26 Nov
2026) say in §7 (12) "Eine Vervielfältigung der Angebote des Internetportals ist nur mit vorheriger
Zustimmung der SMP GmbH & Co. KG gestattet" and protect the "gesamte Daten- und Datenbankstruktur"
(§8 (4)); systematic extraction is also covered by the database right (§ 87b UrhG); photos belong to
the uploaders; listings carry personal data of third parties. `robots.txt` does not disallow the
listing pages. **To do:** send the request of appendix A before the crawl runs in production and
record the answer here; keep the data minimisation of O24; keep `listings.enabled` switchable so the
app works without listings; if SMP refuses, switch the crawl off and fall back to the import in
the student's browser (extension plan F4.3). `product.md` v1.2 (26 Nov 2026) replaced the non-goal
"no scraping of listing sites" by data limits (no contact data, no photo copies, WG-Gesucht only).

**Requests so far (27 Nov 2026, Juju's go "scrape it with a low rate"):** for the parser fixtures
(F4.2) 9 pages were fetched by hand: 3 search pages (WG rooms, 1-room flats, flats) and 6 ads, at
least 20 s apart, with a generic user agent, no login, `robots.txt` read first (listing pages not
disallowed). Raw pages stay in `data/listings_raw/` on Juju's machine (git-ignored); the committed
fixtures are reduced and anonymised (`pipeline/tests/fixtures/listings/README.md`). No crawl runs
until the permission is recorded here.

## N21. Alma was not reachable from outside the university network

**Status:** answered by N23a (27 Nov 2026) · **Related:** architecture O23, §4, extension plan F3.1

On 26 Nov 2026 `alma.uni-tuebingen.de` refused connections from outside (connection refused on
443); the university says the public course catalogue needs no login. **To do (F3.1):** test from
eduroam/VPN and from the server of D1; if the server cannot reach Alma, run the semester crawl from
a team machine inside the network and hand the raw pages to `acquire` as a file source, or ask the
university for an export (extension plan appendix B).

## N23a. Alma recon (F3.1): reachable via VPN, but robots.txt disallows every crawler

**Status:** open, decision needed · **Related:** architecture O23, methodology §3.2, extension
plan F3.1–F3.4, N21

Checked on 27 Nov 2026 from the university VPN with two requests (generic user agent):

- **Reachable:** `https://alma.uni-tuebingen.de/` answers inside the VPN (HTTP 200, a redirect page
  into HISinOne); from outside it refuses connections (N21). Whether the server of D1 can reach it
  is unknown until the server exists.
- **robots.txt** (`https://alma.uni-tuebingen.de/robots.txt`): `User-Agent: *` → `Disallow: /`.
  Only `Googlebot` gets a few allowed paths (public course search, sitemap, published course
  pages). An automated crawler of ours is therefore **not allowed**, whatever the terms of use say.
  I stopped after these two requests: no catalogue page, module tree or iCal export was fetched,
  so page structure, exports and crawl time are not answered.
- **uni-tuebingen.de** (`robots.txt` read the same day) allows crawlers except `/typo3/` and one
  styleguide path: programme pages and the departments' address pages may be read.

**Options:**

1. **Ask the university for an export** (extension plan appendix B): programmes → modules with
   recommended semester → courses with weekday, time and building, once per semester, as CSV or
   JSON. Clean and allowed; answer time unknown. *Recommended, in parallel with 2.*
2. **Programme → department → building from uni-tuebingen.de** (crawler allowed): every
   programme page names its faculty/department; the department pages list their buildings and
   addresses; buildings are matched to the campus sites of `config/campus.yaml`. Gives the
   *sites* of a programme and an even semester-independent share, not the course timetable;
   methodology §3.2 (shares per semester from course hours) would change to "shares from the
   department's buildings" until the export arrives (ask first: methodology change).
3. **Manual collection by the team** for the 10–15 largest programmes from the Alma pages in a
   browser (a person, not a crawler), stored as a reviewed table in `config/campus.yaml`.
4. Keep the current hand-made programme → site table (`config/campus.yaml`, [VERIFY]).

**To do:** Juju decides between 1–4; F3.2 (`alma` source in `acquire`) is not built as planned
while robots.txt disallows it.

## N22. AGENTS.md rule 6 needs the listings writer

**Status:** settled 26 Nov 2026 (Juju's yes; rule 6 extended) · **Related:** architecture O7, O24

AGENTS.md architecture rule 6 says "Only `publish` writes results to PostGIS". With O24,
`publish_listings` writes the `lst_<id>` schemas and the `listings` views. **To do:** extend rule 6
to "Only `publish` and `publish_listings` write …; the API reads only `current` and `listings`"
after the team's yes.

## N23. OSM gaps for sport, hobby and supermarket labels

**Status:** open · **Related:** methodology §3.1, `docs/osm_tagging.md` §5, V10, N9

Measured 26 Nov 2026 on the routing-area extract (F2.1):

- **Under-mapped indoor sports:** yoga 3, martial arts 3, squash/badminton 2, rowing 1
  destination(s); clubs that train in school halls are rarely mapped. These categories are offered
  ("everything in") without a remark in the app (Juju, 27 Nov 2026: "it is as it is").
- **Outdoor equipment counts as a place:** most `table_tennis` (55) and many `basketball` (53)
  and `chess` (6) destinations are tables, hoops and boards in parks and school yards, not clubs.
- **School pitches** usually carry no `access` tag and count as public.
- **Supermarkets in `other`:** Bonus (2), Emmiy, Schmackes (Wanne) have no tag that tells their
  kind; 18 of 87 supermarkets have no `brand`.

**To do:** spot checks of V10 (10 supermarkets, 10 sport places); team members who know a place
may add `sport=*`, `organic=only` or `brand` by hand (N9); re-count in F2.2 on the current extract.

## N24. Alma: polite crawl of the day view decided; shares from one reference week

**Status:** decided 27 Nov 2026 (Juju: "als akademisches Projekt dürfen wir es"; another course
group crawled Alma before); the building and programme patterns below are superseded by N30
(official address list) and N31 (course pages, buildings, real programmes) · **Related:** N21, N23a (branch `docs/juju-alma-recon`), architecture
O23, methodology §3.2, extension plan F3.2–F3.4

Alma's `robots.txt` disallows all crawlers except Googlebot (N23a). Juju decided on 27 Nov 2026 that
the team crawls it anyway, politely: `python -m reach_pipeline.alma crawl` fetches the public day
view "Tagesaktuelle Veranstaltungen" (no login) for the weekdays of one reference teaching week
(`alma.reference_week`), two requests per day (`rate_limit_s` = 20 s apart), user agent naming the
course project, once per semester; pages are kept under `data/raw/alma/<semester>/`. One page holds
a whole day (≈ 1 150 sessions with title, time, module number, room and building). Lecturer names
are never parsed or stored outside the raw pages; committed fixtures are synthetic.

**Deviation from F3.1–F3.3 as planned:** instead of programme → module tree → courses, the
programme of a session comes from its **module number prefix** and the site from its **building
name**, both by patterns in `config/campus.yaml` (`alma.programme_numbers`,
`alma.building_sites`). `shares` sums the weekly session hours per programme × site. Sessions
without a number (≈ 45 %) or room do not count. This gives the sites and shares of the larger
programmes; humanities and social sciences have few prefixed numbers. Methodology §3.2 (shares
from course hours) is met in spirit; the module-tree path stays possible later. **To do:** decide
whether the API weights a programme's sites by these shares (data contract: a `shares` array next
to `programmes.sites`) or keeps equal weights; review the building patterns against the
"buildings without site" list the command logs.

## N25. Label destinations far outside the cells slow the transit routing

**Status:** open · **Related:** methodology §3.1, `stages/travel_times.py`, N23

The full-city run of 27 Nov 2026 routes every cell to the nearest sport/hobby category even when
that is far away, e.g. `sport:golf` (Golfclub Schönbuch, ≈ 5 km north of the last cell).
OpenTripPlanner cannot link that point to its street graph ("Couldn't link …" in the OTP log),
and each failed query takes about 1 s instead of 20 ms, so the transit step drops from ≈ 230 to
≈ 60 queries/s for a while. **To do:** in `travel_times`, query each destination point once
first and skip the points OTP cannot link (time = unreachable, counted in the result report); or
limit label destinations to the routing area minus a margin in `validate`.

## N26. Listings in the demo: cell fit, hotlinked photos, permission still open

**Status:** building block 27 Nov 2026 · **Related:** F4.4, F4.6, F4.7, architecture O24, notes N20, data contract *Listings*

A real crawl of the Tübingen WG-Gesucht search pages (one page per kind, 20 s between requests,
60 ads) ran on 27 Nov 2026: snapshot `data/listings/20261127T090214Z` (60 listings, 386 image links),
published as `lst_20261127t090214z`. A second attempt the same morning stopped after 18 minutes on
a captcha page of a detail ad and wrote no snapshot (the crawler stops on a block page, as
designed); the 09:02 UTC snapshot stays current. *Find* shows the listings behind the toggle with
the fit and weekly
time of the listing's **cell**, not of its point; F4.5 point routing is not built yet. 45 of the
60 fall into a populated cell, and `street`/`marker` geocodes are labelled "address approximate".
Images stay links to the source; some WG-Gesucht images answer 403 and the card then shows the
hatched placeholder. The SMP permission request (extension plan appendix A) is still not sent
(N20); the crawl stays local to the demo until it is.

## N27. Point routing (F4.5): warm latency, cold OTP, cell vs point

**Status:** done 27 Nov 2026 (Juju's task) · **Related:** F4.5, architecture O25, V11, data contract
`POST /api/place`

`POST /api/place` routes one point to the nearest k per weighted type and label and all campus
sites: walk and bike as one Valhalla matrix each, transit and bike + transit as one OTP query per
target and window (concurrency 4), transit capped by walking. The fit is derived from those times
with the same code as `/api/cell`; no cache (O25). The listing detail uses the point and falls back
to the cell if the engines fail; the list's fit stays the cell fit.

Measured on the local stack (27 Nov 2026, 11 targets, default profile): 0.22–0.26 s warm;
3.5 s on the first call after OTP started (graph warm-up). V11 on the same point: median difference
to the cell times 0 min, maximum 1 min; fit 99 vs 99, weekly 133 vs 137 min. Geocoding of listing
addresses moved to `listings/geocode.py` (house → street → marker) and still runs in the crawl; the
API takes the resulting point. The OTP client in `api/otp.py` is a small copy of
`reach_pipeline.otp` (the API image should not pull in DuckDB/GeoPandas); keep the two in sync or
extract a shared package later.

## N28. Routes and university outlines on the map

**Status:** demo 27 Nov 2026 · **Related:** F4.5, F4.7, F3.4, D5/N18

The listing detail asks `POST /api/route` for the fastest walk or bike trip of each destination
(four at most) and draws the Valhalla lines above the cells; transit trips have no geometry in the
API and stay in the table. Opening a listing flies the map to its point at zoom 14.5 and hides the
other WG markers. `university.geojson` (214 OSM footprints, 64 KB) outlines university buildings;
the selected programme's campus sites (default mix Tal + Morgenstelle) get the ink outline and a
stronger fill, the other sites a grey hairline. It is OSM data, not Alma: the Alma pipeline only
has site shares, no building geometry. The filter is `amenity=university`, `building=university`,
operator Universität Tübingen/Universitätsklinikum, or a campus name within 2.5 km of a site.

**Integration (27 Nov 2026):** *Find* no longer toggles between areas and WGs. The WGs are the
primary list (best fit first, top six, the best one opened below the list); the grid hides while a
WG is open, the routes and university outlines are visible, and the areas are a secondary,
collapsible section.

## N29. Wrong campus, unlabelled destinations and opening hours

**Status:** fixed 27 Nov 2026 (Juju: "es wird sehr oft zum falschen Campus geroutet, die Wege sind
unklar, da die POIs nicht angezeigt werden") · **Related:** F4.5, F4.7, F3.4, data contract v1.3.0

**Causes.** (1) The listing detail drew one route per destination type to the *fastest* trip; for
the campus that was the nearest of all four sites, so a biology student was routed to Sand or the
Tal. (2) `POST /api/place` routed to all campus sites, not only the student's. (3) The site points
were rough coordinates from S0.3: Tal, Sand and Schnarrenberg lay 250–300 m from the lecture
buildings (Morgenstelle 14 m). (4) The map showed lines but not where they end or what is there.
Also, label keys (`sport:tennis`) never showed a row in the listing trips (looked up by type).

**Fixes.** The API routes only the student's campus sites (`campus_weights`: campus days, else
programme with Alma shares, else default mix) and each trip carries `point` and, for campus sites,
`share`; the app shows every campus site of the student with its share and draws a route to each
of them; the trips' destinations are labelled markers on the map (name, minutes, mode; campus as
a square). Site points in `config/campus.yaml` now sit at the main lecture buildings (checked
against OSM); they take effect with the next full refresh, because `publish` now takes the campus
geometry from the run's `validate` output instead of re-reading `campus.yaml` (no half update).

**Opening hours.** `publish` writes `destination_details` from the OSM tags that `validate`
already exports (`opening_hours`, `website`/`contact:website`, `wheelchair`): 689 destinations of
run 20261127T080940Z, 429 with opening hours. `open_in_window` says whether the place is open at
the time of its type's trip window (e.g. supermarket on Tuesday 18:00); `opening_hours.py` reads
the common subset (91 % of the tagged values; PH/SH rules are ignored because reference dates are
never holidays) and leaves the rest unknown. **Google Maps was not scraped**: its terms forbid
extracting content, the data would be Google's, not ours to publish, and AGENTS.md rule 8 keeps
the app on OSM. If the team needs more (popular times, ratings), the paid Places API would be the
legal route (ask first: paid product, new service).

## N30. Campus by the official address list, no weekly time, foldable columns, POI cards

**Status:** done 27 Nov 2026 (Juju: "Wege pro Woche und Stunden pro Woche komplett entfernen";
"gefühlt müssen alle ins Tal"; POI details on hover and click; both side columns foldable, the
right one wider) · **Related:** N24, N29, methodology v1.5, data contract v1.4.0

**How the campus was validated before, and why it was wrong.** Alma buildings were matched to
sites by hand-written name patterns (`alma.building_sites`) that were never checked against an
official source, and programmes by module-number prefixes. Two errors made "everyone goes to the
Tal": (1) `S\d` counted for Medicine, but the S-modules (S100 "Explorative Datenanalyse", S110,
S420, …) are economics, so Medicine got 90 % Tal; (2) `QDS` (the psychology master Quantitative
Data Science) counted for Data Science/ML, so that got 78 % Tal. Cyber Valley (Maria-von-Linden-
Straße) was folded into Morgenstelle although it is 1.2 km from it, and the Altstadt buildings
(Schloss, Alte Aula, Burse, Pfleghof) into the Tal although they are 750–1 000 m from it. Nested
room brackets ("Hörsaal A1 (A-206) (Cyber Valley Campus, MVL1 (EG))") lost the building name.

**Now.** `reach_pipeline.uni_buildings` fetches the university's address list (116 buildings, each
with its map sheet A–D, address and institutes; 3 s between requests, raw pages kept in
`data/raw/uni_buildings/`), locates each address in our OSM address index (3 addresses OSM lacks
are placed at the OSM building via `building_points` in `campus.yaml`) and assigns the nearest
campus site → `config/university_buildings.csv` (reviewed, committed, < 25 kB). Alma buildings map
to an official building (`alma.building_addresses`), never directly to a site; 99.6 % of the
sessions with a room match (unmatched: "Metropol", "Villa Köstlin", 17 h). Two sites were added
where many hours are far from every site: **Altstadt** and **Cyber Valley**. Shares from the Alma
week (sites < 10 % dropped): Computer science Morgenstelle 56 / Sand 18 / Cyber Valley 13 / Tal 13;
Data Science/ML Cyber Valley 68 / Morgenstelle 18 / Tal 14; Economics Tal 90 / Morgenstelle 10.
Medicine is not in Alma's day view: Schnarrenberg + Morgenstelle from the faculty's teaching
buildings on the list (Elfriede-Aulhorn-Straße 8/10, Hörsaalzentrum). Humanities (Tal 85 /
Altstadt 15) and social sciences (Tal 70 / Altstadt 30) are faculty estimates from sessions
without a programme in the faculty's buildings; sports science → Sand (Institut für
Sportwissenschaft, Wilhelmstraße 124, 650 m). The new sites need new travel times: `publish` now
fails if `campus.yaml` names a site the run did not route.

**Open.** Programmes are still 14 coarse groups; a student of e.g. Geosciences (GUZ, Morgenstelle)
or Bioinformatics (Sand) has no own entry. Medicine shares from the medical faculty's timetable
(not in Alma) would replace the equal weights. Default mix without programme unchanged (Tal 50 /
Morgenstelle 50, team decision of 24 Nov 2026).

**Weekly time removed.** Trips per week were guesses the student had to make; the weekly sum added
nothing the per-trip times do not show. Removed from config, run schema, API, app, fixtures and
docs; old links with a fourth destination part still load (ignored).

**App.** Both side columns fold (buttons at their inner edge, remembered in localStorage) and the
results column can be dragged wider (or with the arrow keys; double-click/Home = default), so the
comparison shows three places side by side. Hovering or focusing a labelled destination shows a
card with trip window, campus share, open/closed at that time, OSM opening hours, wheelchair access
and website; a click pins it until its × is pressed.


## N31. Campus by building from Alma's course pages: compulsory courses of real programmes

**Status:** built 27–30 Nov 2026 (Juju: "die Uni Gebäude sind immer noch falsch … als WiWi
Mohlstraße, Naukler, Kupferbau, manche Sachen Neue Aula"); course crawl **in progress** · **Related:**
N24 (day view), N30 (official address list), methodology §3.2 v1.6-draft, data contract v1.5.0

N30 mapped Alma rooms to six campus *areas*; a programme then got a share per area, so an economics
student was routed to "Tal" in general. Juju's decisions of 27 Nov 2026: crawl every course page
of the reference week politely (3,027 pages at ≥ 3 s, behind the university VPN), campus at the
level of the **teaching building**, real Alma programmes with a search in the profile.

How it works (`reach_pipeline.alma_courses`, `reach_pipeline.programmes`):

1. The day view of the reference week (N24) gives every session with room, building and the
   course id. Each course page with a room is fetched once (cached as
   `data/raw/alma/<semester>/courses/<unit_id>.html.gz`); its tab "Module / Studiengänge" lists the
   modules (short text `degree|subject|H/N|PO-module`) and the programmes the course belongs to.
2. A module code is matched to a programme name by the overlap of their courses (Jaccard ≥ 0.3).
   A course is **compulsory** for a programme if one of its modules for that programme is not an
   elective by name (`alma.elective_modules` in `config/campus.yaml`: Wahl, Profil, Vertiefung,
   Schwerpunkt, …). Courses open to every programme (more rows than Alma shows) are left out.
3. Weekly hours per course (sessions of the week, parallel groups divided by their number) are
   summed per programme × building. Basis `compulsory` if the programme has ≥ 2 h of compulsory
   courses, else `all` its courses; `override` from `programme_overrides`. Buildings within 60 m
   are one building; shares < 5 % are dropped and the rest renormalised.
4. Output: `config/campus_buildings.csv` (teaching buildings = campus sites, with their area) and
   `config/programmes.csv` (programme, degree, subject, basis, buildings, shares), generated, in git.

**Interim numbers (340 of 2,409 course pages, 30 Nov 2026):** 225 programmes (127 on compulsory
courses, 94 on all courses), 39 teaching buildings (Tal 19, Sand 7, Morgenstelle 6, Altstadt 5,
Cyber Valley 2). International Economics B.Sc. already lands on Brechtbau, Nauklerstraße 47,
Kupferbau and Mohlstraße 36; Economics and Business Administration B.Sc. is still on basis `all`
and drawn to Morgenstelle by electives. The crawl stopped twice on a lost VPN connection; a job
resumes it whenever Alma answers (one request per 5 minutes while waiting).

**Open after the full crawl:** check WiWi (Mohlstraße 36, Nauklerstraße 47, Kupferbau, Neue Aula),
Informatik and Medizin; Humanmedizin (Staatsexamen) is not among the first 340 pages: if Alma does
not list it with rooms, it needs a `programme_overrides` entry from someone who knows the teaching
buildings. The persona "Marie" points at `staatsexamen-humanmedizin` until then.

## N32. Not used

*7 Dec 2026, numbering check.* No note ever had this number: an earlier session used
"N31/N32" only as a working name of the uncommitted Google Maps scraper (see N33, N38). The
number stays free so later references keep their meaning. Also known: N23a stands before N22
(added later, kept for stable links). No number is used twice.

## N33. The map first: folded columns, every WG on the map, POI cards with photo, rating and hours

*29 Nov 2026, Juju's request.* Three changes to *Find*, web only:

- **The app opens on the map alone.** Both side columns start folded on every visit; only the
  width of the results column is remembered (`reach.v1.panels`). The best WG opens only once the
  results column is on screen, so a folded column opens nothing by itself. The white map Juju saw
  after folding the profile was the grid bug fixed on #110 (`e6b2f50`); the working copy in use
  did not have it yet.
- **Every WG is on the map**, not only the open one (before: the open one, or the first ten).
  A click opens the WG's detail in the results column (on phones the sheet at half height) and
  draws its routes and destinations; the open WG is drawn inverted.
- **POI card:** the trip-window line ("Sat, leave at 10:00") is gone. The card shows a photo, a
  star rating with the number of reviews, "open / closed at your trip time" and the OSM opening
  hours, one line per rule with the days in the app's language. It opens above or below the
  marker, wherever it fits.

**Source of photo and rating: open.** Juju chose "UI first, source later". The card reads the
planned optional trip fields `rating`, `review_count`, `photos` (absolute or below the API base)
and `place_url` (credit link); the API does not send them yet, and the data contract is unchanged
until the team decides. Options: Wikimedia Commons via the OSM tags `wikimedia_commons` /
`wikidata` (919 of 4,022 destinations and labels in the 27 Nov run, licence credit needed, no
ratings), or the Google Places API (key and billing account, Google's caching limits). The
unofficial Google Maps scraper left uncommitted in the main checkout (`places/`, "N31/N32") breaks
Google's terms; on 30 Nov 2026 Juju had it finished for a local preview only (N38). OSM has opening hours for 1,836 of the 4,022 places. The
sample data shows a sample photo (`web/public/sample-place.svg`), a rating and hours for every
supermarket.

## N34. WG search like WG-Gesucht, all facts of the open WG, choosing and avoiding POIs

*30 Nov 2026, Juju's request* ("zu unübersichtlich … alle Infos zu dieser WG … filtern und
spezifizieren wie in WG-Gesucht … POI mögen oder einen anderen auswählen"). Web only, no API or
data-contract change; Juju chose the scope "WG detail + Check" and "the fields we have first".

- **Open WG on top.** A WG opened from the list or the map shows all its facts at the top of the
  results column: photos one at a time (all of the ad's photos, linked, never copied), warm and
  cold rent, deposit, room and flat size, rooms, flat-share size, available from/until (or
  open-ended), furnished, address, the features as words (14 normalised keys plus WG-Gesucht's
  own words), the excerpt of the description, the trips and the link to the ad. The other ads
  follow below under "More listings". Only the column scrolls, never the page.
- **Filter and sort** (kept in this browser, `reach.v1.wgFilter`): kind, rent up to (warm, else
  cold), size from, rooms from, flat share of at most, free by, open-ended only, furnished,
  features (all of them), districts (any of them); sort by fit, rent, size or newest. A value an ad
  does not state fails the filter on that value. The same filter thins out the WG squares on the
  map; the open WG stays.
- **WG squares** show a card on hover or focus (photo, title, kind and district, rent, size,
  flat-share size, fit) and open the WG on click.
- **Choosing a POI.** The point route already sends the nearest k places per type (k = 3 for
  most types). In the WG's trips table ("change") and on the pinned POI card ("Choose another")
  the student picks another of them (name, minutes, rating if known); the routes and labels
  follow. "Avoid this place" removes it everywhere in this browser (`reach.v1.avoid`): the next
  place of the type counts in every WG detail, and Check leaves it out of its trips table. The
  avoided places are listed in the profile with "Count again" and an undo toast. The city grid
  and the fit numbers are the API's and do not change (that would need an `avoid` list in the
  student profile of the data contract; not done).
- **More WG-Gesucht fields** (flatmates as a group, smoking, floor, heating, internet speed) would
  need the parser, the data contract and a new crawl: deferred.

## N35. University buildings at building level, with a card on click

*30 Nov 2026, Juju's request* ("mit den Alma-Daten die perfekten Gebäude anzeigen … auf die
Gebäude klicken und sehen, welches Gebäude das ist"). Web and the outline script only.

- `web/scripts/make-university.py` now keeps every OSM building near a campus area that is tagged
  as university, holds a teaching building of `config/campus_buildings.csv` (Alma, N31) or a
  building of the official address list `config/university_buildings.csv` (N30). Each footprint
  carries `building_id` (teaching building within 25 m, else the nearest footprint up to 80 m for
  an address point far from its outline), `title`, `address`, up to 6 `institutes` (entrance notes
  and duplicates dropped), `area` and the OSM `name`. Result on the 30 Nov extract: 358 footprints
  (0.16 MB), every teaching building of the interim tables has a footprint.
- The map draws the programme's teaching buildings in ink (`programme.sites` are building ids since
  N31; without a programme, the buildings of the default mix). Data from before N31 names areas
  (`tal`, `morgenstelle`, …): then all buildings of the area are drawn, and the card says "in this
  part of the university". The bundled fixtures are still at area level.
- A click on any university building opens its card: name, address, the share of the student's
  campus time there (or "courses are taught here, not in your programme"), the institutes. The
  click does not open the cell under it.
- After the full Alma crawl and `programmes build`, rerun the script (command in its docstring)
  and the fixtures (`make-fixtures.ts`) so they carry building ids.

## N36. Illustrated 3D map mockup: what to decide, what is deferred

*30 Nov 2026, Rico's request.* A design exploration in `mockups/illustrated-map/` (never deployed;
README there), built on the scan in `docs/ui_scan.md`. MapLibre 6.19 with its own "illustrated"
style, 3D terrain from cached Mapterhorn tiles (LGL DGM, dl-de/by-2-0) and mock fits.

- **Decision for the team:** whether any of the look goes into `web/`. It breaks `design.md`
  R1, R2 and R5 (O27); relief and hillshade are the parts most useful for the bike-climb question
  and could also be drawn in the Atelier greys.
- **Terrain under D5:** a production version needs the DEM from our own origin (extract or
  PMTiles built on the server, like the basemap of N18), not the Mapterhorn endpoint.
- **Deferred:** approach B, a three.js "Diorama" view (terrain mesh from a heightmap with a
  painted watercolour texture, instanced trees, extruded houses with gabled roofs, NPR shading,
  orthographic oblique camera, raycast click → cell → Check). Adds the `three` dependency; not
  built.
- **Open bug:** a terrain render artefact over the rail yard at some camera positions (README
  "Known limits"); cause not found.

## N37. The illustrated map in the app

*30 Nov 2026, Rico's request* ("baue diese map in unsere bestehende ui ein … das 3d modell mit
shadow usw"). The look of the mockup (N36) now draws the app's map; the rest of the UI is
unchanged. Decisions by Rico: the fit as a wash, an exception for the map in `design.md` (§6.1),
the generated data committed under `web/public/basemap/illustrated/`, 3D as the default view.

- **Map:** `web/src/map/` (style, canvas art, wash, houses, trees, 3D/flat). The 100 m cells stay
  as an invisible layer for clicks, the pointer, the nearby outline and the no-data hatch; the
  wash is painted from their centres and served as raster tiles through a `reachwash://` protocol.
- **Bug found on the way (also the mockup's "terrain artefact"):** watercolour patterns added
  only when a tile asked for them (`styleimagemissing`) were missing for good in tiles already
  being laid out: one quarter of the map had no fills in the flat view, and the terrain smeared
  stripes in 3D. All images are now added on `style.load`. Invalid polygons (self-intersections
  from simplifying and rounding) are repaired in the script as well.
- **Cost:** 28 MB of static files (largest `buildings.json` 8 MB). 3D loads houses and trees once
  (≈ 9 MB, ≈ 0.7 s of map work on a laptop GPU); the flat view never loads them.
- **Review round (Rico, "10/10, also zoomed out"):** overview layer around the city and DEM to
  z11 over it (the map was a square in bare relief when zoomed out); two-light hillshade by zoom,
  elevation tint, contour lines (contourpy, already in the pipeline environment) and hill/river
  names from OSM; house heights by zoom and ground shadows; pins, POIs, routes and cards in the
  mockup's style (design.md §6.2). Two bugs found by the tests: a marker CSS `position` broke
  MapLibre's placement, and the WG hover card opened over the new pin and swallowed the click.
- **Open:** `architecture.md` §10 (O27) still says "monochrome map ramp" (needs a yes to change);
  whether to delete the earlier `tuebingen.geojson` + `style.json` (4.5 MB, no longer loaded);
  serving the files from the server instead of Cloudflare once S1.5 exists.

## N38. The three scrapers: where the code is, how to run them, what is open

**Status:** 30 Nov 2026 · **Related:** N20, N23a, N24, N26, N31, N33, architecture rule 8

All three run offline on a team member's computer, write to the git-ignored `data/` and never run
in the app (AGENTS.md rule 8). None of their raw data is in the repository; test fixtures are
anonymised or synthetic.

| Scraper | Code | Run | Output | Rate, stop | Permission |
|---|---|---|---|---|---|
| WG-Gesucht ads | `reach_pipeline.listings` on `dev` | `make listings` (= `… listings.crawl`, then `… listings.publish`); a shared snapshot: `make listings-publish` | `data/listings/<snapshot>/`, schema `lst_<snapshot>` | 20 s between requests; stops on a captcha page | SMP request not sent (N20, N26); demo only |
| Alma course pages | `reach_pipeline.alma_courses`, `reach_pipeline.programmes` on `dev` | `uv run python -m reach_pipeline.alma_courses crawl` (cached pages are skipped, so it resumes), then `… programmes build` | cache `data/raw/alma/<semester>/courses/`; `config/programmes.csv`, `config/campus_buildings.csv` | one page at a time, 3 s apart, needs the university VPN | `robots.txt` disallows crawlers; team decision 27 Nov (N23a, N24) |
| Google Maps place details | `reach_pipeline.places` (pipeline only) in the draft PR of `feature/juju-place-crawl`; history on `exp/juju-place-media` | a local copy of the config with `place_media.enabled: true`, then `uv run python -m reach_pipeline.places.crawl --config <copy>` and `… places.preview --config <copy>` | `data/places/<snapshot>/places.parquet`, `photos.parquet`; preview `data/places/preview/index.html` | one request at a time, 2 s apart; stops on HTTP 403/429 or a captcha; writes every 25 places and resumes | none: Google's terms forbid it, the data and photos are Google's (N33) |

**State on 30 Nov 2026, 16:15 CET:**

- *Alma:* the full course crawl is running (800 of 2,085 open pages). `dev` holds the interim
  tables from 340 course pages (N31). Open after it: `programmes build`, review (WiWi: Mohlstraße
  36, Nauklerstraße 47, Kupferbau, Neue Aula; Informatik; Medizin, which may need
  `programme_overrides`), commit the two CSVs, rerun `web/scripts/make-university.py` and
  `web/scripts/make-fixtures.ts` so outlines and fixtures carry building ids (N35), refresh.
- *WG-Gesucht:* the snapshot of 27 Nov 2026 (60 ads, `data/listings/20261127T090214Z/`) is
  current; no new crawl. The code on `dev` is the code that made it. Teammates get the same ads
  by copying Juju's snapshot folder (shared outside GitHub, not through the repository) into
  `data/listings/` and running `make listings-publish` (tested on 30 Nov: 60 listings live in
  the API). `make listings` wraps the documented crawl command; as a make target it has not run
  yet. On the server the daily listings job (O24) is still to be set up with the server files.
- *Google Maps:* Juju asked for a one-off look at what Google holds for all of Tübingen's POIs
  before deciding on the official Places API. The session of 27 Nov left the crawler
  uncommitted; it is now on `exp/juju-place-media` (snapshot commit plus fixes: one request per
  destination id, no unnamed places, progressive writes, a local preview page, tests on a
  synthetic answer), and its pipeline part is proposed for `dev` on `feature/juju-place-crawl`
  (switched off in `config/config.yaml`, no DB, API or contract change) so everyone has the
  same version. A trial matched 3 of 5 university buildings (rating, reviews, photos); the
  crawl of the 882 named places of the 30 Nov run is running. The results and the preview stay
  on Juju's computer and are not published. The branch also holds the 27 Nov drafts of the run
  schema, API and POI card fields for the place details; they are not part of the data contract
  (Juju: "warte damit").
  **Long crawls (30 Nov, evening):** Google stops answering after about an hour of searches.
  After `max_consecutive_failures` the crawl now writes what it has, waits `failure_pause_s`
  (900 s) and goes on, at most `max_pauses` (8) times before it stops. `--since <snapshot id>`
  goes on with a refresh that stopped: only snapshots from that id on count as asked, so the
  answers of the older crawl it refreshes are asked again.
  **Slow crawl (1 Dec, night):** Google answers some searches with a binary page
  (`application/octet-stream`, no compression we can read) instead of the data; the same search
  gives the data minutes later. Five tries with other headers cost about 80 s per such place and
  never helped, so a failure took most of the time (25 places in 6 min instead of about 2). Now
  one more try after 10 s, then the place is marked failed and the next run asks again. A Mac
  that sleeps also stops the crawl: run it under `caffeinate`.
- **Decision open for production:** licensed source for photos, ratings and hours: Google Places
  API (key, billing account, Google's caching limits, conflicts with rule 8 if fetched at
  runtime) or OSM + Wikimedia Commons (free, credit needed, no ratings).

## N39. WG-Gesucht crawl: every ad, checked against the site's count, resumable

**Status:** 30 Nov 2026 · **Related:** N20, N26, N38, architecture O24, data contract *Listings*

Juju on 30 Nov 2026: WG-Gesucht lists 370 ads in Tübingen (318 WG rooms, 22 one-room flats, 29
flats, a few houses), the app showed 60. Cause: the crawl of 27 Nov read one search page per kind
(3 × 20 ads, N26), and `max_search_pages: 10` would have stopped at 200 WG rooms; nothing compared
the result with the site's own count, and a block lost the whole crawl.

- **Every page.** Page 0 of each kind links to its last page (16 pages of WG rooms on 30 Nov); the
  crawl reads up to there and stops early at a page without new ads. No cap any more (Juju: all
  ads in Tübingen, the app's filters narrow them down); `--max-pages N` limits a test run.
- **Checked.** The active chip of the search (`WG-Zimmer (318)`, else the page description) is the
  site's count per kind. The crawl logs found vs. advertised per kind and warns below
  `min_complete_share` (0.95). Houses (`haeuser-in-…`) are not a kind of the data contract and stay
  out.
- **Resumable.** Parsed ads (the same minimised rows as the snapshot, never raw pages) go to
  `data/listings/partial/rows.parquet` every 10 ads; a new crawl takes them over if they are still
  on the search pages and fetches only the rest. The file is removed after a complete crawl.
- **A block is waited out.** On HTTP 403/429 or a captcha page the crawl waits `block_pause_s`
  (900 s) and tries again, `block_retries` (3) times; it never tries to get around the block. Then
  it writes a partial snapshot (known ads kept as before, the new ones fetched so far) and exits
  with code 3; `make listings` still publishes it, and the next run continues.
- **Slower, not hidden** (Juju 30 Nov 2026): `request_interval_s` 20 → 30 s. A first full crawl is
  about 370 ads + 18 search pages ≈ 3 h 15 min; daily runs fetch the search pages and only the new
  ads (a few dozen requests; known ones are carried over, N26). On the server it runs at night
  (deployment runbook step 8). Changing the user agent, proxies or captcha solvers to get past a
  block were asked about and are ruled out (architecture §7). The permission mail to SMP
  (extension plan appendix A) is the way to a crawl without that risk; Juju sends it.
- **Network errors (30 Nov, first full run):** the fetcher had no retries, so one 30 s timeout
  after 170 of 315 new ads ended the run with exit 1 and nothing was published. Now timeouts,
  network errors and 5xx are retried after 30, 60 and 120 s (`network_retries`,
  `network_backoff_s`); an ad that is gone (404/410) is skipped; any error that stays ends like a
  block: partial snapshot, published, exit 3, the next run continues.
- **A card that is no ad (30 Nov, second run):** the flat search has a card with `data-id="0"`
  that links back to the search page; it became a listing `wg_gesucht:0` without data and the
  publish failed on its empty `last_seen`. A card now counts only if it links to the ad with its
  own id. The second run fetched all 371 ads (317 new); 370 are live.

## N40. POI cards with the crawled Google Maps details

*30 Nov 2026, Juju.* Every POI the app routes to shows its photo, the Google rating with the number
of reviews, the address, the opening hours and a link to the place on Google Maps, as soon as the
computer that publishes has a crawl snapshot (`data/places/`, notes N38).

- `publish` reads all snapshots (newest answer per destination wins), keeps the matched places of
  the run's destinations and labels and loads `place_media` and `place_photos` with the run
  (`reach_pipeline.places.publish`). Without a snapshot both tables stay empty: the server, which
  never crawls, has no Google data and the cards show the OSM details only.
- The API adds the fields to each trip (`pois.add_media`) and serves the photos itself
  (`GET /api/photos/{id}/{index}`), so the browser never asks Google. OSM opening hours and website
  win where OSM has them; Google's fill the gaps and the card says "Opening hours (Google Maps)".
- Review texts are not crawled or shown: they carry names and opinions of third persons. The card
  shows the star value and the number of reviews.
- The WG detail showed only campus rows since the campus became a mix of single buildings (N31):
  the six trip rows were all buildings. Now at most three campus buildings (largest shares) and the
  other destinations keep their rows.
- Check shows the rating next to each destination in the trips table.
- **Every POI is searched (30 Nov):** the crawl takes every destination and label of the run, of
  every type, also types added to `config.yaml` later. Places without a name (370 of 1,265: 302
  sport places, 44 parks) are searched as "<category> <nearest street>, Tübingen" and count only
  within 75 m. Google's categories must contain a word of `place_media.categories` (per type or
  `type:label`); a type without words is still searched, by name and distance (40 m without a
  name), and the crawl log names it so its words can be added. Statuses `category_mismatch` and
  `no_query` show where the word lists or the streets fall short.
- **Category, business status, photos:** the card shows Google's category and, if Google says
  one, the business status ("Dauerhaft geschlossen"). Category and status sit at the positions
  gosom/google-maps-scraper reads (MIT). Up to 10 photos per place are kept; the search answer
  usually carries about three, and more would need the full place page, which only a browser
  builds (Playwright, not added). Not taken over from gosom or the google-maps-scraper-kit
  (AGPL): proxies, the changed user agent, review texts, e-mails and phone numbers.
- **Open:** Google's terms do not allow storing and showing their data in a public app; before the
  hosted app shows any of it the team needs the official Places API (with its attribution rules) or
  another source. Until then this stays a local preview. Since 7 Dec 2026 `place_media.enabled` also gates `publish` and the API
  (N43).
- **Resumed crawls (30 Nov, evening):** a newer `failed` search (no readable answer) no longer
  hides an older answer of the same place, and the snapshot files are inputs of `publish`, so a
  new or resumed crawl alone republishes. Before, 20 places lost their details after the first
  refresh crawl stopped, and `publish` skipped as "up to date".

## N41. Every building of a programme on the map

*30 Nov 2026, Juju.* A programme's buildings were not all outlined:

- **Merged buildings:** official buildings closer than 60 m form one destination (methodology
  §3.2), but only the building it is named after carried the id, e.g. only the C-Bau of
  Morgenstelle 6–14. `programmes build` now writes `members` to `campus_buildings.csv` (every
  official building of the destination with teaching hours) and `make-university.py` gives each
  member's footprint the destination's id. The routing is unchanged (one point per destination).
- **Missing footprints:** the OSM export took building ways only. Building relations (207, among
  them the Hörsaalzentrum Morgenstelle, the university library, the Medizinische Klinik, the
  Hautklinik and the Alte Frauenklinik) were missing, and Morgenstelle 16 was drawn on the
  chemistry building.
- **Wrong neighbours:** every footprint within 25 m of an address point took it, which in the old
  town added private houses, the Stiftskirche and the Melanchthonschule. Now each address point
  takes its own footprint; only footprints tagged as university join a point by distance, and only
  when no other official address is nearer.
- **Not mapped:** 34 of 7,943 session hours (0.4 %) are in the Kino Metropol (30 h of large
  lectures) and the Villa Köstlin, which are not on the university's address list.
- **Full crawl (30 Nov, 18:40):** 2,085 course pages, 259 programmes (174 by compulsory hours),
  40 destinations; 219 footprints, 63 with a teaching id. The old-town destination is now named
  after the Burse (`bursagasse-1`, most hours) instead of `muenzgasse-11`, and Hintere
  Grabenstraße 26 (81 h) is new: both need one routing run (with transit) before `publish`
  accepts the tables; the published run still has the 39 sites of the interim tables.
- **Open:** Alma has no course pages of Humanmedizin and Zahnmedizin, so they are not offered;
  the persona `marie` (`staatsexamen-humanmedizin`) already pointed to a missing programme in
  `dev`. A `programme_overrides` entry needs a routed clinic building. The web fixtures still
  mirror the campus areas by hand (`make-fixtures.ts`).

## N42. Every place of the chosen categories as a pin with its symbol

*30 Nov 2026, Juju* ("dass man die POIs auch alle anklicken kann für die ausgewählten Kategorien,
gerne sollen die alle passende Logos in den Pins haben für die jeweilige Oberkategorie"). Until now
the map showed only the trip destinations of the open WG (and the favourite supermarkets and
sport categories as names without a card).

- **API:** `GET /api/places` (data contract v1.7.0) lists every place except the campus with the
  details of a trip: OSM hours, website, access and the crawled Google details (photos, rating,
  reviews, address, category, status). One list for everyone (992 places, 270 KB, 0.07 s on the
  local run); the browser picks the student's types, favourites and categories, so the profile
  never reaches the server (rule 9). It replaces `/api/label-destinations` in the app; the old
  endpoint stays until the team drops it.
- **Map:** from zoom 13 (a district) a MapLibre symbol layer draws the places as round petrol pins
  with their type's symbol; overlapping pins give way to each other. Hover shows the same card as a
  trip, a click pins it. Places that are already a trip of the open WG are not drawn twice; those
  trip markers carry the symbol too (dark petrol, campus terracotta). Juju chose the district zoom
  and one colour with white symbols over a colour per type.
- **Symbols:** drawn for reach as strokes on a 24-unit grid (`web/src/map/icons.ts`): basket,
  fork and knife, book, cross, doctor's bag, tree, a house with an arched door for every faith,
  glass, film frame, train, ball (sport and university sport), star (hobby), mortarboard. No icon
  set and no brand logos.
- **Tests:** the sample build exposes its map as `window.__reachMap` (also the dev server), so
  Playwright can find the pins drawn on the canvas (`places.spec.ts`).
- **Crawl done (1 Dec):** the refresh crawl asked every place (two passes, 7 without an answer);
  after `publish` 521 places have Google details and 1,300 photos (before 331 and 605), 93 of
  them sport places. Many unnamed pitches and small parks have no Google entry. A place without
  an OSM name now shows the source's name (`source_name`, 39 places, e.g. a sports hall OSM
  tags only as "basketball").
- **Card layout (1 Dec):** a card near the map edge was cut off (MapLibre places it before the
  photo has its height, and a tall card fits neither above nor below). The card now opens on the
  side of the pin with more room, shifted sideways near the left or right edge, no taller than
  that room (the rest scrolls inside the card), above the legend. The photo fills the top of the
  card, its "‹ 1 / 3 ›" is a pill on the photo, and the close button is a round paper button
  with a shadow, visible on any photo.
- **Open:** two mosques with names were not matched (category or distance; not checked yet).
  `design.md` §6.2 (Rico) does not describe the place pins yet. The canvas pins are not reachable
  by keyboard; the trip markers of the open WG are.

## N43. Google place details in the hosted app (on since 12 Dec 2026)

**Update 12 Dec 2026:** Juju switched `place_media.enabled` on in `config/config.yaml`; the text below is Rico's decision of 7 Dec that this reverses. Risk accepted by Juju: the repository is public, the app runs under the university's name, Google's terms forbid the scraping and the photos belong to third parties. `enabled: false` is the single switch back.

*7 Dec 2026, Rico's decision when bringing #122 and #125 into `dev` (option b: merge the code,
no Google data in production).* Before, `place_media.enabled: false` stopped only the crawl:
`publish` loaded every snapshot under `data/places/` and the API served the details and
`GET /api/photos/…` whenever a run had them. The repository is public and the app runs under the
university's name, while Google's terms forbid scraping and the photos belong to third parties
(N33, N38, N40).

- The one switch now gates all three: the crawl, `publish` (no snapshot is read and none is an
  input of the stage; `place_media` and `place_photos` stay empty) and the API (no crawled
  fields on trips or places, `GET /api/photos/…` answers 404 without asking the database).
- `config/config.yaml` keeps it off, so the server never shows Google data; the local preview of
  N38/N40 works as before with a local copy of the config that sets `enabled: true`, for the
  pipeline and for the API (`REACH_CONFIG`).
- No schema change: the two tables exist in every run, as before without a snapshot.
- **Open:** a licensed source for photos, ratings and hours (N38, "Decision open for
  production"); the crawler code itself stays in the public repository.

## N44. Security review before the first production deploy

**Status:** open · **Related:** docs/deployment.md, `compose.prod.yaml`, `infra/deploy/`,
architecture §9, §12, O19, O24

*7 Dec 2026, Juju.* A read-only review of the repository (API, pipeline, frontend, Compose,
workflows, git history, dependencies) found no critical issue: no SQL, command or path injection,
no XSS, no secret in the working tree or the history, no known vulnerability in the Python
packages or the shipped JavaScript. Juju asked to fix the high and medium findings without
touching the frontend (branch `fix/juju-security-hardening`):

- **H1** unbounded request content blocked the event loop (20,000 duplicate labels: 1.8 s per
  request; 20,000 duplicate modes: about 620 MB). Duplicates are dropped, `labels` takes only
  `grocery`, `campus_days` 0–7, no NaN or Infinity, the fit runs in the threadpool.
- **H2** the deploy key could run any shell as a `docker` group member. It now runs only
  `infra/deploy/ssh-gate.sh`, and the server fetches the release files of `main` itself.
- **M1** `/api/place` could route hundreds of targets: profile checked first, at most
  `api.place.max_targets`, deadline `api.place.timeout_s`, `api.place.rate_cost` tokens.
- **M2** no body limit, the whole profile was the cache key: 413 above `api.max_body_bytes`,
  SHA-256 key.
- **M3/M4** behind the tunnel every client could share one rate-limit bucket; IPv6 clients could
  rotate addresses. `client_ip_header: cf-connecting-ip`, start refused without trusted proxies
  in production, one bucket per IPv6 /64.
- **M5/M6** the project's npm packages ran in the jobs holding the deploy secrets or the
  Cloudflare token: builds moved to jobs without secrets, Wrangler from a lockfile without
  install scripts.
- **M7** no memory limits, log rotation or privilege limits in `compose.prod.yaml`; **M8** the
  PostGIS image still shipped PostgreSQL 18.1. Now `postgis/postgis:18-3.7` (PostgreSQL 18.7)
  and all third-party images pinned by digest; `migrate` updates the extension.
- **M9** the Makefile gave the superuser connection to every stage and its Docker targets would
  run `compose.yaml` on the server: only `migrate`/`publish`/`run` get it, the Docker targets
  stop with `REACH_ENVIRONMENT=production`.

**Open before the first production deploy (people, not code):**

- Install `ssh-gate.sh` and `backend.sh` root-owned and restrict the deploy key
  (deployment.md, step 2a); set `REACH_ENVIRONMENT` and `REACH_REPO_URL` in the server `.env`.
- A separate Cloudflare account for previews (M6, replaces N12).
- Check once after the first deploy that the API sees client addresses through the tunnel
  (CF-Connecting-IP); until then that is an assumption.

**Not fixed (frontend, by decision):** M10, no security headers (`web/public/_headers` with CSP,
`frame-ancestors`, `nosniff`, `Referrer-Policy`).

**Low findings, open:** FastAPI docs (`/docs`, `/openapi.json`) public; `/api/health` shows
version and build SHA and uvicorn sends `server: uvicorn`; `/api/place` and `/api/route` return
engine error texts (internal OTP URL); the failure webhook URL can reach the log on HTTP errors
(`notify.py`), and pipeline errors go to the webhook unfiltered; the cell id is in the uvicorn
access log; `make tiles-build` sources a flag file from `data/`; downloads have no size limit;
`/api/place` with `university_sports` answers 500 (`nearest_k: null`); `source_url` of listings
is not checked for `https:`; `app_read` has no `statement_timeout`; a blocking DNS lookup in the
rate limiter; GET endpoints have no rate limit or cache; unused repository secret
`PROJECTS_TOKEN`; `main` lets admins bypass its protection; `http://localhost:5173` in the
production CORS list; build cache in the image job; single-stage images without signature; no
backup (S3.2); no Dependabot or audit in CI; WG-Gesucht images load from the source.

**S3.1:** the tile and graph builds have no production service, so the scheduled `make refresh`
of architecture §12 cannot run on the server as is; it needs a `refresh` on `compose.prod.yaml`.

## N45. The server is a netcup VPS

*7 Dec 2026, Rico.* The team rented a netcup **VPS Lite 3 G12.5s** for production instead of
Konstantin's home server (O18 before): KVM, 8 vCores, 16 GB RAM, 320 GB SSD (block storage up to
4 TB), 1 Gbit/s (throttled to 100 Mbit/s while the 24-hour average is above that), IPv4 + IPv6
/64, location picked by netcup (Nuremberg, Vienna or Amsterdam), snapshots and a remote console;
16.66 € / month incl. VAT, minimum term and billing period 2 months (product page read 7 Dec
2026).

- **Stays:** Docker Compose, the Cloudflare Tunnel for the API and the deploy SSH (O19), the
  domain (O20), the 16 GB memory budget, all workflows and secret names.
- **Changes:** the VPS has a public IP. The runbook (`docs/deployment.md`) now starts with a base
  step: key-only SSH, no root login, `ufw` deny-incoming except SSH, unattended upgrades, swap,
  Docker from Docker's repository, a snapshot. "LAN SSH" became admin SSH; the remote console
  is the break-glass access. `compose.prod.yaml` publishes no port (checked), which matters
  because Docker bypasses `ufw`.
- **Open:** who of the team pays and holds the netcup account; the Debian version of the image
  **[VERIFY]**; the measured memory of the first deploy (architecture §12).
- Earlier notes that say "ProDesk" or "home server" (N15 and the S1.5 entries) describe the plan
  of their date.

## N46. Real 3D from official LGL data (local only)

*7 Dec 2026, Rico's request* ("lokal läuft die App mit echten Gebäuden aus LoD2 (mit Dächern) auf
echtem Gelände aus DGM1"). A time-boxed test of how the map looks and how exact it is with the
state's own 3D data instead of the drawn houses (N37). Local only: nothing of it is deployed.

- **Data:** 18 ZIPs from LGL Open GeoData (9 × LoD2 CityGML 1.0, 9 × DGM1 XYZ, 2 × 2 km tiles
  E 501–507, N 5372–5378 km; 175 MB, `data/raw/lgl/manifest.json` with SHA-256). 20,866
  buildings (27,721 buildings and parts), all with roof and ground surfaces (no LoD1-only block);
  roof form unknown (9999) for 1,783 of 27,721 (6.4 %), drawn from their LoD2 geometry; Z
  312.9–533.6 m. One ZIP failed twice on SSL timeouts and loaded on the third try.
- **Height reference:** LoD2 `urn:adv:crs:ETRS89_UTM32*DE_DHHN2016_NH`, DGM1
  `ETRS89_UTM32` / `DE_DHHN2016_NH` (CSV per tile): one system, no geoid conversion; the script
  stops on any other value. MapLibre draws terrain heights with one metre scale (the map centre's),
  so the buildings take their x, y from `MercatorCoordinate.fromLngLat` per vertex and their
  absolute z in metres through the same matrix as the terrain (`fromLngLat(…, z).z` would scale z
  by each vertex's latitude: up to ≈ 0.25 m off the terrain 3 km from the centre).
- **Build** (`web/scripts/make-lgl3d.py build`): 217 s, peak 0.88 GB RAM (DEM 150 s; buildings
  alone with `--keep-dem` ≈ 40 s). 354 Terrarium tiles z13–16 (56 MB, lossless WebP), 36 building
  files (25 MB, 815k triangles, 447k vertices; Float32 error < 0.1 mm, lon/lat fit < 0.02 mm);
  11 of 316,279 polygons degenerate (zero area), skipped.
- **Accuracy** (`… check`, all numbers against the DGM1):
  - terrain tiles at 1,000 random points: z16 RMSE **0.010 m** (P95 0.019, max 0.13 m); z15
    0.048 m; z13 0.23 m (MapLibre uses the coarser tiles only when zoomed out);
  - building base at all 182,356 footprint corners of 18,915 buildings (bridges and canopies left
    out): median |Δz| 0.43 m, **P95 3.5 m** (target 0.3 m not met). The cause is the model, not the
    placement: LoD2 BW has one flat ground polygon at the **lowest** terrain point of the
    footprint, so on a slope the uphill corners lie inside the hill (56.5 % of the corners
    more than 0.3 m below the terrain). Against that lowest point the ground height matches:
    median **0.019 m**, P95 **0.26 m**. 0.41 % of the corners are more than 0.3 m above the
    terrain; 732 of the 790 buildings with such a corner stand on ground that varies > 0.3 m
    under them. The largest are ground polygons of building parts high above the terrain
    (Stiftskirche +44.6 m, Brunnenstraße 3 +17.9 m, Österbergstraße 16 +13.5 m,
    Collegiumsgasse 5 +13.2 m; not examined further);
  - five buildings by hand, the card shows the LoD2 values (clicked in the app):

    | Building | LoD2 id | Function | Measured height | Top above ground | Ground (NHN) |
    |---|---|---|---|---|---|
    | Stiftskirche | DEBW_001000szxBi | Kirche | 40.8 m | 57.3 m (tower) | 336.4 m |
    | Schloss Hohentübingen | DEBW_001000szxJu | Schloss | 28.4 m | 28.4 m | 361.9 m |
    | Neue Aula | DEBW_001000szxJz | Hochschulgebäude | 24.9 m | 24.9 m | 326.6 m |
    | Hörsaalzentrum Morgenstelle | DEBW_001000szyaq | Hochschulgebäude | 47.9 m | 47.9 m | 451.1 m |
    | Wohnhaus Fürststraße 101 | DEBW_001000szAfv | Wohnhaus | 9.0 m | 9.0 m | 326.7 m |

    For the Stiftskirche LoD2 gives a measured height of 40.8 m, while its highest LoD2 point
    (the tower) is 57.3 m above its ground polygon.
- **Map** (`web/src/map/lgl3d.ts`): a "Real 3D" toggle next to "3D" when `LGL3D_DIR` is set; the
  LGL tiles drive the terrain at exaggeration 1.0 (outside the area the illustrated map's tiles);
  a three.js custom layer loads the 1 km building files in view (from zoom 13), cream walls,
  roofs by ALKIS roof form, fine outlines, soft light from the south-west; the drawn houses inside
  the area step aside (marked by their first corner; MapLibre's `within` does not take polygons);
  a click on a building shows function, address, heights, roof form of the clicked part and the
  LoD2 id. Wash, routes, pins and WG squares lie on the terrain as before. Without `LGL3D_DIR` the
  build has no three.js (743 kB) and no toggle.
- **Speed** (Altstadt, 1440 × 900, camera turning for 6 s, Chrome with the laptop GPU, Apple M3
  Pro): Illustrated 59 fps, Real 3D 60 fps; with 4× CPU throttling 21.6 vs 26.4 fps (one mesh per
  1 km file is cheaper than thousands of fill-extrusion houses).
- **Aerial image and LGL look** (Rico, same day, after the LGL's own 3D view): the 9 DOP20 RGB
  ZIPs (2.2 GB, flight 2025-08-08, TrueDOP, 1 km TIFFs 5000 × 5000, EPSG:25832) become 4,979
  WebP tiles z12–18 (211 MB; 551 s, peak 1.7 GB; `make-lgl3d.py dop`). In Real 3D the image lies
  over the drawn land, roads and hillshade inside the area, with the fit wash moved above it;
  drawn trees step aside like the houses; buildings take the LGL's colours (white walls, red
  pitched roofs, light grey flat roofs, clear sun). Outside the area the illustrated map stays.
- **Whole map, Map | Satellite, Houses** (Rico, same evening: "für größere map ebenfalls …,
  Real 3D ist etwas random", the LGL's DOM page as the look for the drawn map). The data now cover
  the whole map (E 493–511, N 5366–5382 km, 288 km², 72 LGL tiles): LoD2 195 MB, DGM1 963 MB,
  DOM1 896 MB (GeoTIFF, read with Pillow) and DOP20 (≈ 17 GB of ZIPs, tiled ZIP by ZIP and deleted
  afterwards, their SHA-256 kept). Output: 83,384 buildings (2.67 M triangles, 85 MB), terrain
  2,502 tiles (402 MB), DOM1 relief 2,518 tiles (661 MB); `build` 989 s / peak 2.0 GB, `dom`
  1,463 s / peak 1.7 GB, one DOP20 ZIP ≈ 60 s / peak 0.7 GB. Accuracy over the whole map: terrain
  z16 RMSE 0.011 m (P95 0.017, max 0.11); ground height vs the lowest terrain corner median
  0.017 m, P95 0.19 m; all corners P95 |Δz| 2.6 m (slopes, as above), 0.35 % more than 0.3 m above
  the terrain. The single "Real 3D" toggle is gone: with LGL data the map always has the true
  terrain and the LoD2 houses (3D); **Map | Satellite** chooses the DOM1 relief (warm hillshade,
  trees and gardens as texture, design.md §6.1) or the aerial image; **Houses** switches the houses
  (drawn or LoD2) off and on in every build. The LoD2 houses take two looks: cream walls and warm
  roofs in soft light on the map, the LGL's white walls and red roofs in clear sun on the photo,
  both a little darker near the ground; the drawn trees and houses step aside inside the area.
- **Bugs found on the way:** lighting flipped with the view (the sign of a 4×4 determinant with
  entries around 1e8 is not reliable); now every triangle keeps its LoD2 polygon's outward
  orientation (99.98 % of the roofs face up) and the shader uses that normal.
- **Open now (declared since N48):** Pillow (WebP tiles) is not a declared dependency, here as for
  `make-illustrated.py`; the script tests that need it skip without it (a yes for
  `uv add --dev pillow` lets CI run them). (The "Real 3D" button that touched the "Sample data" badge on
  phones is gone; Map | Satellite is a second row.) The illustrated contour lines and hillshade still come from the Mapterhorn tiles.
- **Missing for production:** serving the tiles from the server instead of `npm run dev` (81 MB
  for 36 km²; Cloudflare's static assets are not the place, D5/A6), the whole city (about three
  times this area; size not measured), a pipeline stage with manifest instead of a hand-run
  script, a decision on three.js (+188 kB gzip) in the deployed bundle, memory on phones (every
  loaded 1 km file is expanded to non-indexed triangles with normals and colours; not measured on
  a device), and DOP20 aerial images (not loaded in this session).

## N47. More from the LGL data: topo map, trees, street gradients, sun, the WG's house, elevation profiles

*8 Dec 2026, Rico's request* ("mach 1-7" on the seven proposals after N46). Everything except the
elevation profile is local only, like N46 (`LGL3D_DIR`; nothing in `public/`, no three.js in a
deployed build).

1. **Elevation profile of a live route** (every build): the WG detail shows under each walk and
   bike trip a small profile with the climb, descent and steepest stretch over 50 m. Heights come
   from our own Terrarium tiles (`map/elevation.ts`): with LGL data the DGM1 tiles at z15 (1.6 m
   per pixel), otherwise the illustrated map's z12 tiles (≈ 20 m per pixel; around Tübingen
   also from the LGL DGM1 via Mapterhorn). Points every 10 m, averaged over 30 m; the DGM1 is the
   bare ground, so a dip of at least 2 m and at most 80 m long between two higher points is taken
   for a bridge and bridged (`logic/profile.ts`, unit tests). Valhalla's own heights for the bike
   costing are not used here; the profile is display only, the travel times stay Valhalla's.
2. **Sun and shadows**: **Sun** opens a time of day (05:00–21:45) and a day (today, 21 March,
   21 June, 23 September, 21 December); the sun position for Tübingen (`map/sun.ts`, the
   Astronomical Almanac's low-precision formulas, CET/CEST by the EU rule, unit tests: 21 June
   noon 65°, 21 December 18°) lights the LoD2 houses and trees, turns the relief (DOM1 and the
   drawn hillshade) to the sun's direction and height, and the houses cast shadows: every wall and
   roof vertex is moved along the sun's rays to the plane of the building's lowest ground point.
   The shadows are drawn before the houses without a depth test (MapLibre's terrain mesh is
   coarser than the DGM1 and hid a plane at ground height) and once per pixel (stencil); so a
   hill in front of a shadow does not hide it, and on a slope the shadow lies on the ground plane,
   not on the slope. Hills shade but cast no shadows; trees cast none.
3. **The open WG's house**: when the ad's address was geocoded to the house
   (`geocode_precision = house`), the LoD2 building whose ground polygon contains the point turns
   petrol (the WG pins' colour) and its card opens with "The house of this WG", heights and about
   how many storeys (3 m each, from the middle between eaves and ridge, flat roofs from the top;
   none for structures below 2.5 m). Ads geocoded only to the street or district mark nothing.
4. **Trees from the laser scan** (`make-lgl3d.py trees`): nDOM = DOM1 − DGM1 (both 1 m,
   DHHN2016); a tree is a crown top (highest point within 7 × 7 m, at least 4 m, vegetation
   ≥ 3 m) outside the LoD2 ground polygons (+1 m) and outside the basemap's forests (those keep
   the DOM1 relief); its crown radius is the mean distance in 8 directions to where the nDOM drops
   below 55 % of the top. 747,789 trees, 15.1 MB in 1 km files (`t/{E}_{N}.bin`), 44 s, peak
   0.7 GB. Drawn as low-poly crowns (icosahedron) on a trunk in the sage greens of the drawn
   trees, or deeper greens on the aerial image, from zoom 14.5 (15.5 on phones); **Trees**
   switches them. Each 2 km ZIP pair is done alone: a crown on its border can be found twice.
5. **Street gradients** (`make-lgl3d.py slope`): every street of the basemap cut into pieces of
   ≤ 20 m, heights at both ends from the DGM1, written when ≥ 3 % (59,033 pieces, 17,866
   written, 2.4 MB; peak 0.5 GB). Pieces within 12 m of rivers, canals, water and rail are left
   out (1,460: bridges and underpasses read wrongly in a bare-ground model), so are those steeper
   than 15 % on main roads or 30 % elsewhere (169: overpasses). **Hills** colours them 3–6 %,
   6–10 %, ≥ 10 % in ochre to brick, with a legend (not on phones).
6. **Topo** (`make-lgl3d.py topo`): the official DTK10 (1:10,000, 5 × 5 km sheets, 0.5 m per
   pixel, 20 sheets E 490–510 × N 5365–5380, 210 MB of ZIPs, licence dl-de/by-2-0) as lossless
   WebP tiles z12–17 (z17 0.40 m per pixel), the third choice next to Map and Satellite.
   16,641 tiles (12,400 at z17), 767 MB, sheets updated February to September 2026; peak 0.7 GB,
   17 h wall clock because it ran next to the DOP20 tiling (not measured alone).
7. **Phones and production**: on touch screens and small screens the layer loads tiles only
   right around the view, keeps at most 16 tiles (48 on desktop, the oldest far ones are
   dropped), draws crowns with fewer faces and without antialiasing. Pillow became a dependency of the pipeline package with N48 (Rico's yes, 9 Dec 2026).
   Serving the tiles from the server (the data are now
   ≈ 3.5 GB; Cloudflare's static assets are not the place, D5/A6) followed in N48.

DOP20 after N46: all 72 ZIPs of the whole map tiled (one download failed three times with
"connection reset" and was fetched again): 38,114 tiles z12–18 (28,418 at z18), 1.51 GB, flights
8–9 August and 8 November 2025; ZIP by ZIP 14,413 s in total (most of it while other jobs ran;
alone ≈ 60 s per ZIP), pyramid 534 s. The 63 ZIPs outside the core are deleted, their SHA-256
stay in `data/raw/lgl/manifest.json`.

**Controls and camera** (Rico, 8 Dec 2026: "2D 3D über Map Satellite … die anderen Einstellungen
… über ein Zahnrad oben rechts … in 3D besser bewegen, in andere Himmelsrichtungen schauen, näher
ranzoomen, den Winkel besser handeln"). Top left only what the map is: **2D | 3D** and, with LGL
data, **Map | Satellite | Topo**. Every layer switch (Grid, Houses and, with LGL data, Trees,
Hills, Sun with its time and day) is behind a **gear** at the top right. In 3D the map turns
freely and tilts up to 85° (was 72°) with a sky at the horizon; below zoom and compass five
buttons turn by 45°, tilt by 15° towards the horizon or the top view, and go back to the start
view; the gear explains right-drag, Ctrl-drag, Shift + arrows and two fingers. 2D stays flat and
north up (no turning or tilting). Closest zoom 18 (was 17), with LGL data 19.5, where the 20 cm
aerial image and single houses still hold. The camera can end up inside a house when it is very
close and low; one zoom step out or the reset button helps.


## N48. The LGL 3D map on the production site

*8 Dec 2026, Rico* ("auf main sollen Skripte alle Dateien runterladen, damit die Map vollständig
lädt auf unserer finalen Webseite"; chosen: "VPS + Tunnel", "three.js in 3D laden"). Architecture
O28.

- **Where the data come from:** the server builds them itself. `make-lgl3d.py fetch` downloads
  the sheets of the area in config `lgl3d` (`area_km` E 493–511, N 5366–5382, the same 72 tiles
  of 2 km and 20 DTK10 sheets as locally) with resume and retries (config `download`) and records
  URL, size, SHA-256 and time; `all` then runs build, dom, trees, slope, topo and the DOP20 ZIP by
  ZIP (each ZIP deleted after tiling) and the aerial pyramid, each step once (`.done/<step>`),
  one run at a time (lock), and writes `.complete`. The pipeline image carries the script and the
  illustrated map's files it reads (base.geojson for forests and streets, the z8–12 elevation
  tiles outside the area).
- **Who starts it:** `backend.sh activate` after a production deploy, in the background, until
  `.complete` exists; not in the rollback drill (`REACH_LGL3D_BUILD=0`). A deploy during a run
  starts a second container that exits at the lock.
- **How the browser gets them:** the API serves `LGL3D_DIR` under `/api/lgl3d/` (Starlette
  static files: no paths outside the folder, 404 for missing files, `Cache-Control` 1 day for
  tiles and 5 minutes for `manifest.json` from config `api`), outside the per-route rate limits
  and through the existing tunnel, so Cloudflare's edge caches the tiles. No new service, image
  or tunnel route. The frontend build has `VITE_LGL3D=1` (deploy.yml): the data come from
  `${VITE_API_BASE}/lgl3d/`; the base map, layer switches and LGL attribution show only once the
  manifest has loaded, so the site stays the illustrated map while the server builds.
- **Not yet verified:** a run on the VPS (duration, the 100 Mbit/s throttle note of O18 applies
  only above a 24-hour average), Cloudflare's caching of `.bin`/`.geojson` (by default it caches
  `.webp` and `.json`; the others go to the server, ≈ 100 MB in total), and phones on the real
  site.
- **Pillow** is a dependency of the pipeline package now (Rico's yes, 9 Dec 2026): the image
  reads and writes the WebP tiles with it, and the script tests no longer skip without it.

## N49. A quiet 2D map, routes along the streets, own destinations

*9 Dec 2026, Rico* ("2D … beim Ranzoomen unübersichtlich, ohne Krickeleien, kein Höhenprofil in
2D"; "die Routen … gerade Strichellinien"; "Suchleiste … locations hinzufügen", chosen: any
address as a destination).

- **2D:** the flat map draws no elevation: the tint, hill shading and contour lines of the drawn
  map and the DOM1 relief (every house and tree a bump) show only in 3D. The houses are plain
  footprints in 2D (loaded from zoom 13.5; no walls, shadows or tree symbols), and the
  watercolour textures of the land fade from zoom 14 to 17.
- **Routes:** the straight dashed lines were the sample data's stand-ins (fixture mode draws an
  L to each destination); the live API returns Valhalla's line along the streets. Routes are now
  solid (walk petrol, bike terracotta, wider when zoomed in; design.md updated), and *Check* draws
  them too, for its newest place: one per destination type, by bike where the profile has it,
  else on foot. The production database has no listings yet, so without *Check* no route showed.
  `npm run dev` can send `/api` to the production API (`API_PROXY`) to see real data locally.
- **Own destinations** (product 3b, methodology §8.3): up to five addresses from the address
  search in the profile ("Own destinations"), kept in `localStorage`; each WG and place shows the
  walk and bike time to them from live routes (`POST /api/route` with a `destination` point, data
  contract v1.9.0) and draws the routes. They cannot enter the fit: there are no times per cell
  for an arbitrary point. Not yet: transit times and a link that carries them.
- **Until the next deploy** the production API (v0.1.0) refuses a `destination` point, so a dev
  server proxied to it shows "–" for own destinations.

## N50. The LGL map on the server, for real

*15 Dec 2026, Rico* ("Script, das auf dem Server genau diese Version zieht … Satellit und Map …
anliegende Kacheln, damit Zoomen und Ränder sauber sind … auf main pushen, Server zieht alles").

- **Why nothing came:** `/api/lgl3d/manifest.json` answered 500 in production. The `lgl3d` job
  ran as the image's user `reach`, which may not write into `/opt/reach/data` (the deploy
  user's; the pipeline stages run with `--user "$(id -u):$(id -g)"` for that reason), so
  `data/lgl3d` never appeared, and Starlette's static files raise a RuntimeError (500) for a
  folder that does not exist. The API also had the whole data folder mounted, which its user may
  not enter.
- **Now:** `backend.sh activate` creates `data/lgl3d` (0755), the API mounts only that folder
  (read-only) and answers 404 while files are missing or unreadable (tests), and the job runs as
  the deploy user after **every** deploy: it downloads what is missing, builds what is not done
  for the configured area and exits at once otherwise (lock, `.done/` markers).
- **Clean edges:** `lgl3d.area_km` is the map's bbox plus one 2 km tile all round
  (E 491–513, N 5364–5384 km: 110 tiles instead of 72, ≈ 9 GB more aerial-image ZIPs, deleted
  after tiling), so the map has LGL data to its edges. The aerial image and the DTK10 are built
  down to zoom 10, so they do not vanish when zooming out. A changed area rebuilds every step
  and keeps the downloads.
- **Push to `main` → the deploy pulls the release by its SHA and starts the job**; the first
  run takes hours. Progress: `ls /opt/reach/data/lgl3d/.done`; the site shows the LGL layers as
  soon as `manifest.json` is there (after the terrain and buildings step).

## N52. Google place details: more matches, reviews per star, no repeated photos

*23 Dec 2026, Juju's request* (address, opening hours, rating, ratings of the users and better photos
for every POI; for a local look at the result). The crawls up to 1 Dec had an answer for 521 of
1,271 places, and 422 of them showed the same photo two or three times.

- **Search on the map:** the crawl first searches the name (without a name: the category) on a map
  centred on our point, then "name, Tübingen" as before. That finds the branch around the corner and
  places outside the city. The status `no_query` no longer occurs.
- **Names:** a shared word of their own counts up to 250 m (`max_match_distance_m`). A word many
  places have (`generic_name_words`: "Praxis", "Kirche", …) or only the same start of a word counts
  up to 60 m (`weak_name_max_distance_m`), so two practices in one street stay two places. For
  `person_types` (doctors) a common word never counts when the names differ: two practices in one
  house would get each other's rating.
- **Reviews per star:** Google sends the number of reviews with 1 to 5 stars only when a search has
  exactly one result, so a matched place is searched once more by name and address and compared by
  Google's place id. If that search has no readable answer, the place is kept with `complete = false`
  and asked again by the next run. Stored as `rating_counts`, shown as bars on the POI card.
- **Review texts stay out** (N40): they carry names and opinions of third persons.
- **Photos:** compared by content, landscape first, 960 × 720 instead of 640 × 360. The search answer
  carries about two different photos per place; more would need the full place page in a browser.
  A photo that does not load leaves the card's gallery instead of showing a broken picture.
- **Still without details:** many small parks and sports pitches, which Google does not list.
- `place_media.enabled` stays on in the repository (Juju, 23 Dec 2026), so a crawl and a refresh on
  the server publish these details in the hosted app; the risks of N43 apply.
