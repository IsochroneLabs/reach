# Implementation plan — reach

> **Version:** v1.0 draft (21 Nov 2026). This is the single place for progress. Update the status
> block at the end of every step. A new session continues with: *"Continue with the next open step
> in docs/implementation_plan.md."*

reach helps students who are new to Tübingen decide where to live, by showing how long their own
everyday trips take from each part of the city on foot, by bike (with hills) and by bus, and
explaining the differences in plain language.

## Status

*Production handoff verified on 8 Dec 2026. First production data verified on 9 Dec 2026.*

| | |
|---|---|
| **Done** | S0.1 (restatement, port table, answers of 21 Nov 2026) · S0.2 (this plan, confirmed 21 Nov 2026 with three changes) · S0.3 (sources of truth, PR #78 merged 21 Nov 2026) · S0.4 foundation (PR #80, merged 24 Nov 2026) · S0.5 walking skeleton (PR #81 and verified post-merge preview dispatch after PR #130) · Product v1.1 and S2.1–S2.6 web app on fixtures (#87, #89–#94, merged 24 Nov 2026) · Phase 1 core S1.3, S1.4, S1.6–S1.10 and the extension stack F1–F4 (#95–#113 brought in by #115, 30 Nov 2026) · S1.5 deploy implementation (#131, 30 Nov 2026) · illustrated map, scrapers, POI cards and place pins (merges of 7 Dec 2026, below) |
| **Merged 7 Dec 2026** | [#124](https://github.com/IsochroneLabs/reach/pull/124) UI scan · [#127](https://github.com/IsochroneLabs/reach/pull/127) illustrated map mockup (N36) · [#128](https://github.com/IsochroneLabs/reach/pull/128) illustrated 3D map in the app (N37) · [#120](https://github.com/IsochroneLabs/reach/pull/120) scraper docs and make targets (N38) · [#123](https://github.com/IsochroneLabs/reach/pull/123) WG-Gesucht crawl of every page (N39) · [#122](https://github.com/IsochroneLabs/reach/pull/122) Google Maps place crawl, off by default (N38) · [#125](https://github.com/IsochroneLabs/reach/pull/125) POI cards (N40) · [#126](https://github.com/IsochroneLabs/reach/pull/126) building outlines (N41) · [#129](https://github.com/IsochroneLabs/reach/pull/129) place pins (N42). #122 and #125 went in as code only (Rico: no Google data in the hosted app) |
| **In progress** | [#132](https://github.com/IsochroneLabs/reach/pull/132) `place_media.enabled` also gates `publish` and the API (N43, draft) · S2.7 quality (axe, keyboard), CI step for unit tests · F4.7 remainder (filters, gallery, listing places in *Check*), F4.8 UI, F4.9 daily schedule, F5, F3.5 |
| **CI on `dev`** | red since 7 Dec 2026 (and on 30 Nov for #131), two causes: (1) `preview` checks the alias right after the deploy and `curl --retry` does not retry a stale page, so it often still sees the previous SHA (a rerun passes); (2) the e2e tests `panels.spec.ts:41` and `listings.spec.ts:85` (WG markers on the illustrated 3D map) are flaky on the GPU-less runner even with the longer CI timeouts. Fix proposals: retry the content check until the SHA matches (workflow change, needs a yes); run the WG marker tests on the flat view like the map-click tests (3c68ca5) |
| **Parallel Playwright CI (14 Dec 2026)** | Desktop and mobile Playwright projects run on separate GitHub runners. The required `web` check waits for both, and production continues to require the reusable CI workflow to pass. |
| **Next** | The S1.11 first-production-data checks are complete. V1 reference measurements and the v0.2.0 release are tracked below. |
| **First verified production deploy (8 Dec 2026)** | The `production`, `smoke-production` (Playwright) and `report` jobs passed in [deploy attempt 5](https://github.com/IsochroneLabs/reach/actions/runs/48072185641/attempts/5). The frontend and API served build SHA `1f53f60b81d9e4f9c88521f0cf04fbf2ffa5dfaf`, and `/api/health` returned HTTP 200 with `status: ok`. |
| **v0.2.1 deploy blocked in CI (14 Dec 2026)** | [The `main` deploy](https://github.com/IsochroneLabs/reach/actions/runs/49313391309) skipped production after the desktop LGL building-card test timed out on both attempts. The traces show that the building tile loaded, but the canvas lookup and coordinate projection consumed most of the click budget. The test now positions the camera over the fixture house in 2D before enabling 3D and reads the click coordinates in one browser call. Three local runs each on desktop and mobile passed. |
| **3D camera test in CI (14 Dec 2026)** | [PR #151's browser run](https://github.com/IsochroneLabs/reach/actions/runs/49324800184/job/151777602851) passed the LGL building-card test. The separate camera test failed on mobile during map startup and then while waiting for the tilt. The camera test now waits for the flat illustrated map, zooms in and uses reduced motion before checking the real turn and tilt controls. The LGL suite still covers the LGL scene. Three local runs each on desktop and mobile passed. |
| **Small camera fixture (14 Dec 2026)** | [The combined run](https://github.com/IsochroneLabs/reach/actions/runs/49333537244) still stalled on the camera test in both projects. The camera test uses a 64-pixel flat elevation tile and empty map overlays through browser fixtures. It checks MapLibre terrain, camera controls and view persistence. Other map tests continue to exercise the full data. Three focused runs per project passed locally in 1.3 minutes total. |
| **Production data at handoff and recheck (8 Dec 2026)** | `/api/meta`, `/api/programmes`, `/api/campus-sites` and `/api/destination-types` returned HTTP 503 with “no data published yet” at handoff and on recheck. The map needs bounds from `/api/meta` to initialize. The frontend and API still served the verified SHA. |
| **Refresh gap (8 Dec 2026)** | Fetched `main` matches the deployed SHA. Fetched `dev` at `fab284e5c49d756892383406bf9fa49ab67cc12f` has the same `Makefile` and `compose.prod.yaml`. The local tile and graph builders exist, while production Compose has only the routing servers. The local Makefile Docker targets reject `REACH_ENVIRONMENT=production`. |
| **S1.11 test clip (8 Dec 2026)** | Run `20261208T151955Z` passed input and result validation and published 53,244 travel-time rows for 87 cells to disposable PostGIS. Result validation warned that cycling was no slower than walking for 93.2% of pairs. Local reference, fit and cell requests returned 200. Validation peaked at 3,097.9 MB RSS and travel times took 369 s at 200.5 MB RSS. The [one-time server procedure](deployment.md#pipeline-on-the-server) is ready for the production run. |
| **S1.11 first production publish (9 Dec 2026)** | Run `20261208T154419Z` switched `current` at 03:32 CET. It published 1,380,864 travel-time rows for 1,984 cells across 31 districts. Input validation passed with one destination-label warning. All seven result checks passed. Valhalla verified its tiles and grades, and OTP verified a 21-minute bus trip. The detached continuation completed through cleanup. |
| **S1.11 live verification passed (9 Dec 2026)** | Loading the citywide model hit the API's 1 GiB limit and returned HTTP 502. The VPS operator recreated just the API on the same release with a 3 GiB limit. With that limit, peak container memory reached 1,110,388,736 bytes and the OOM counters stayed at zero. `/api/meta` returned bounds and the published run ID. `/api/programmes`, `/api/campus-sites`, `/api/destination-types`, the Lena persona fit and cell detail all returned HTTP 200. Fit ranked 31 areas across 1,984 cells. Playwright showed the live Tübingen map and the ranked areas with scores and reasons. |
| **Security review (Juju, 7 Dec 2026)** | High and medium findings fixed (`fix/juju-security-hardening`, #134) except M10 (frontend headers, excluded by Juju). See [N44](notes.md#n44-security-review-before-the-first-production-deploy) for the pre-deploy checks. |
| **Extensions** | [`docs/extension_plan.md`](extension_plan.md), phases F0–F5; what is done is in `dev` (#115 and the merges of 7 Dec), the open parts are under *In progress* |
| **Deadlines** | production still uses the naldo feed that ended on **12 Dec 2026**; a feed valid until **12 Jun 2027** is published, the refresh has to run (N14) · reference trips (S1.0, `docs/reference_trips.md`): none collected yet, new dates Tue 12 / Sat 16 Jan 2027, needed for S3.3 (**16 Jan 2027**) · WG-Gesucht permission from SMP (N20, N39): answer needed by **4 Jan 2027**; the request is not sent yet (Juju), although a full crawl ran on 30 Nov 2026 (N39) despite N20's "no crawl until the permission is recorded" |
| **Decided** | T1 → O17 OpenTripPlanner for transit and bike + transit; M5, M6 · D1–D4 → O18–O21: Konstantin's 16 GB home server, Cloudflare Tunnel, own domain, previews on the production API (23 Nov 2026) · fit formula M1 (27 Nov 2026) · QF1–QF6 → O22–O27 (26 Nov 2026) · illustrated map as the app's map (design.md §6.1, Rico 30 Nov 2026) · Google place details stay out of the hosted app (N43, Rico 7 Dec 2026) |
| **Open decisions** | D5 basemap (production target: self-hosted PMTiles; the illustrated map's files are served from Cloudflare until S1.5, N37) · licensed source for photos, ratings and hours (Places API or OSM + Wikimedia, N38) · `architecture.md` §10 (O27) still says "monochrome map ramp" (N37) · default campus mix without a programme (§7) · Zensus rent: keep as reference or drop (N16) |
| **Closed, not merged** | #79 T1 spike report · #96–#99, #101–#106, #109–#113 (brought in by #115) · #114 (as #117) · [#107](https://github.com/IsochroneLabs/reach/pull/107) listings UI and [#108](https://github.com/IsochroneLabs/reach/pull/108) point routing (closed 30 Nov 2026) · #83–#86 docs stack (brought in by #118) |
| **Deviations** | S0.4 and S0.5 were built on `feature/juju-phase0` and `feature/juju-delivery-skeleton` instead of the `rico-…` branches named below (at Juju's request; Rico to confirm) |
| **Releases** | v0.1.0 deployed on 8 Dec 2026 ([#138](https://github.com/IsochroneLabs/reach/pull/138)). v0.2.0 open. |

## How to use this plan

- Steps are numbered `S<phase>.<n>`. Each step lists branch, files, tables/workflows, checks and
  a done criterion. Order inside a phase: plan → yes from your human → small commits on the
  branch → checks → draft PR into `dev` → report → stop.
- When this plan is confirmed, it counts as the AGENTS.md confirmation for the folders, files,
  `compose*.yaml`, `infra/`, workflows, data-contract tables and structure it **names
  explicitly**. Still needing their own "yes": every dependency, existing config values,
  deviations from this plan, every change to `docs/architecture.md` / `docs/methodology.md`, the
  fit formula, and T1/D1–D5.
- Report at the end of each step: what changed, checks with results, PR link, open points. At the
  end of each phase also: branches, commits, workflow runs, preview/deploy URLs, runtime/memory,
  doc changes, on track yes/no.
- Never: merge, mark ready, tag, release or delete branches without an explicit instruction; push
  to `dev`/`main`; touch `archive/2026-11-21-planner`; create, read or print secrets.

## Milestones and releases

| Phase | Target | Release (PR `dev` → `main`, 2 approvals, merged by a human) |
|---|---|---|
| 0 Plan and foundation | 30 Nov 2026 | **v0.1.0** walking skeleton: placeholder page through `main` → `deploy.yml` → Cloudflare; backend job skipped with a warning. First real test of the deploy chain. |
| 1 Backend | 14 Dec 2026 | **v0.2.0** real production with backend: pipeline + API on the server of D1, deployed by `deploy.yml` with smoke test and rollback |
| 2 Student web app | 9 Jan 2027 | **v0.3.0** *Find* and *Check* in the browser |
| 3 Hardening | 16 Jan 2027 | **v0.4.0** scheduled refresh, measured memory, backups, rollback drill, validation report |
| Buffer | 22 Jan 2027 | **v1.0.0** submission |

Versions follow SemVer (`CONTRIBUTING.md`). Every release PR moves the `Unreleased` entries of
`CHANGELOG.md` into a version section and bumps `version` in the `pyproject.toml` files and
`web/package.json`. Tags and GitHub Releases only on explicit instruction.

## Assumptions recorded on 21 Nov 2026 (S0.1)

| # | Assumption / answer |
|---|---|
| A1 | Origins = populated Zensus 100 m cells **plus** cells containing an OSM residential address (for *Check*); rankings use populated cells only. |
| A2 | Computation per 100 m cell; ranking and reasons per district / Teilort (OSM admin levels 9 and 11); the map colours cells; *Check* shows the user's own cell. |
| A3 | Trip windows: weekday + reference date per window; GTFS times > 24:00 handled correctly; night window on Fri/Sat nights. |
| A4 | Refresh runs **sequentially** (routing engines and pipeline not at peak at the same time); assumption for T1 and the 8 GB memory budget. |
| A5 | Role `supervisor_read` kept, marked **[VERIFY]** (Rico checks whether it is a course requirement). |
| A6 | D5 basemap decided in Phase 2; criterion: no user data to third parties. |
| A7 | `issue-sync.yml` / `github_sync.py` are not ported; progress lives in this file. |
| A8 | Archive `requirements.txt` is not ported (uv only; `uv export` can regenerate it on request). Archive `.dockerignore` is ported in S0.4 and adapted (no web entries; pipeline image added). |

## Phase 0 — Plan and foundation (target 30 Nov 2026)

### S0.1 Restatement and port table — done (21 Nov 2026)

Answers: A1–A8 above. Port table: see S0.4.

### S0.2 Implementation plan — done (21 Nov 2026)

- **Branch:** `docs/rico-foundation` (shared with S0.3; one draft PR after S0.3).
- **Files:** `docs/implementation_plan.md`.
- **Done when:** your human confirmed the plan; committed as `docs(repo): add implementation plan for the rebuild`.

### S0.3 Sources of truth — done (21 Nov 2026, PR #78)

- **Branch:** `docs/rico-foundation`.
- **Before writing:** read the archive's `docs/notes.md`, `docs/data_contract.md`,
  `docs/osm_tagging.md`, `docs/validation_report.md` and `config/config.yaml` in full; check
  whether Zensus 2022 publishes average net rent on the 100 m grid (source, licence, suppression).
- **Files, in this order, one commit each, diff shown before each commit:**
  1. `docs/glossary.md` — new terms (mode, routing profile, student profile, persona, destination,
     destination type, fit, trip window, area, origin kinds, …); kept old terms (cell, run, stage,
     manifest, `current`, provenance, test clip, …); old terms removed (15-minute city, class,
     deficit, lack/sufficient, recommender, housing potential, …).
  2. `AGENTS.md` — project line, status, terms, sources of truth, commands (marked *planned*
     until they exist), stack, architecture rules (incl. "transit engine: decision pending"),
     delivery rules, where things are, branch/release/commit rules, Never list.
  3. `README.md` — title + summary, status with CI/deploy badges (*planned* until the workflows
     exist), what it does, architecture picture, layout, getting started, data sources, docs,
     team, milestones.
  4. `docs/product.md` — user, their questions, U1–U3, non-goals, cut order, onboarding draft.
  5. `docs/architecture.md` v1.0-draft — components, data flow, CRS, spatial model (A1, A2),
     routing profiles, trip windows (A3), pipeline stages, DB schemas, API, frontend, delivery
     pipeline, memory budget (A4); decisions: carried-over O-numbers (renumbered, with origin),
     **T1, D1–D5 [OPEN]**; change log.
  6. `docs/methodology.md` v1.0-draft — origins and destinations, modes and trip windows, travel
     time definition per mode (incl. transit legs), **fit [OPEN]** with formula proposal and
     examples, weekly travel time, explanations, rent (if a legal source exists), relation to
     classic accessibility measures; validation **V1–V8** (below); change log.
  7. `docs/deployment.md` — environments, delivery flow, workflows, every secret (name, purpose,
     minimal scope, exact creation steps), required status checks, runbook skeleton.
  8. `docs/data_contract.md` — roles (`supervisor_read` [VERIFY]), `meta`, manifest, file layout;
     result tables marked *planned (S1.4)*.
  9. `docs/notes.md` — carried-over findings with origin (Valhalla memory per worker, slopes in
     all costings, cost vs. time routing, `costmatrix` only, block vs. one-source matrix) and new
     open points.
  10. `docs/osm_tagging.md` — how tags are read, access rule, student destination types and hobby
     categories with tags (draft, completeness checked in S1.6).
  11. `CHANGELOG.md`, `.env.example`, `config/config.yaml`, `config/campus.yaml`,
     `config/personas.yaml` (drafts with comments; values that need evidence marked).
- **Checks:** every link and path exists or is marked *planned*; terms match the glossary;
  `architecture.md`/`methodology.md`/`AGENTS.md`/`README.md` use the same one-line definition.
- **Done when:** all files committed, draft PR `docs(repo): sources of truth for the student rebuild` into `dev`.

### S0.4 Port the foundation — target 27 Nov · ready to merge (PR #80, approved 23 Nov 2026)

- **Branch:** `refactor/rico-port-foundation`. Every commit message names its archive source path
  (`git checkout archive/2026-11-21-planner -- <path>`, then adapt). After every commit:
  `uv run ruff check . && uv run ruff format --check . && uv run pytest` green.
- **Commits (one per area):**

| # | Area | Archive source → target | How |
|---|---|---|---|
| 1 | uv workspace + tooling | `pyproject.toml`, `.python-version`, `pipeline/pyproject.toml`, `api/pyproject.toml` | descriptions; drop dev deps `pulp`, `highspy`, `matplotlib` (experiments only); `uv lock` fresh (not copied) |
| 2 | Pipeline core | `config.py`, `context.py`, `errors.py`, `notify.py`, `manifest.py`, `metrics.py`, `cli.py`, `db.py` + tests | config models for kept sections only; stage list reduced to ported stages |
| 3 | Acquire + inputs | `stages/acquire.py`, `osm.py`, `zensus.py`, `boundary.py`, `gtfs.py`, `transit.py` + tests, `tests/fixtures/tiny.osm` | `gtfs.py`: reference weekday → reference date per trip window (A3) is done in S1.6, ported as is here |
| 4 | Validate + tiles + Valhalla | `stages/validate.py`, `stages/tiles.py`, `valhalla/client.py`, `config/valhalla.json` + tests | validate keeps population, coverage and GTFS checks; facility-subtype checks dropped |
| 5 | Publish + cleanup + DB | `stages/publish.py`, `stages/cleanup.py`, `infra/db/roles.sql`, `infra/db/migrations/0001_meta.sql` + `db` tests | publish mechanism (`run_<id>`, atomic `current` switch) kept; old result tables removed; `run_schema.sql` rewritten in S1.9 |
| 6 | API skeleton | `api/src/reach_api/{__init__,main,settings,deps,db,cache,ratelimit,valhalla}.py` + `test_health` | health only (+ build SHA), error handlers, CORS allowlist from config; old read/live routes and queries dropped |
| 7 | Compose, Makefile, images | `compose.yaml`, `Makefile`, `infra/api.Dockerfile`, `.dockerignore`, `config/test_clip.yaml`; new `infra/pipeline.Dockerfile` | services db, valhalla, valhalla-build, api, pipeline (no Caddy locally); Makefile without slides/experiments/old stages |
| 8 | Folder rules + contributing | `pipeline/AGENTS.md`, `api/AGENTS.md`, `CONTRIBUTING.md` | rewritten for the new project; dev 0 approvals (a human merges after own review), main 2 approvals |

- **Not ported:** `count`, `score`, `recommend`, `housing`, `scoring.py`, `results.py`,
  `landuse.py`, `validate_results.py`, `experiments/`, API `routes/`, `web/`, `slides/`,
  `issue-sync.yml`, `github_sync.py`, `requirements.txt`, `infra/web.Dockerfile`; `infra/Caddyfile`
  waits for D2. Ideas carried over: block batching + prefilter + `costmatrix` (→ S1.8), matrix
  vs. `/route` check, monotonicity → "bike ≤ walk", completeness checks, sensitivity, slope
  comparison, reproducibility (→ V-numbers).
- **Checks:** lint + tests green; `uv run pytest -m db` against local PostGIS green;
  `docker build -f infra/api.Dockerfile .` and `-f infra/pipeline.Dockerfile .` succeed;
  `make refresh REACH_CONFIG=config/test_clip.yaml` runs acquire → tiles on the clip.
- **Done when:** draft PR `refactor(repo): port the foundation from the archive` into `dev`.

### S0.5 Walking skeleton — target 29 Nov · ready to merge after #80 (PR #81); Cloudflare setup open

- **Branch:** `feature/rico-delivery-skeleton`.
- **Dependencies to confirm first:** Vite, React, TypeScript, ESLint, Playwright (versions
  proposed in the step plan); Cloudflare's current recommendation (Pages vs. Workers static
  assets) checked with sources; official Wrangler action pinned to a commit SHA.
- **Files:** `web/` placeholder (name + build SHA from build-time config, `VITE_API_BASE`),
  `web/tests/` Playwright smoke test; `.github/workflows/ci.yml` (jobs: python, db-contract, web
  lint/build/Playwright, docker-build without push; **preview deploy job on pull requests from
  branches of this repository and on push to `dev`**, URL in the run summary; skipped for fork
  PRs, which get no secrets); `.github/workflows/deploy.yml` (full structure: `ci` on the merge
  commit → build and push images to GHCR by SHA → frontend to Cloudflare → backend job **skipped
  with a warning** without server secrets → smoke test → rollback + webhook on failure → summary;
  triggers: push to `main` and `workflow_dispatch` with a SHA and a target input; one
  `production` environment restricted to `main`; `concurrency`; least-privilege `permissions:`;
  all third-party actions pinned to SHAs).
- **Constraint (checked 21 Nov 2026, GitHub docs "Manually running a workflow"):**
  `workflow_dispatch` only works for workflows that exist on the default branch, here `dev`. So
  the PR itself is tested through the preview job in `ci.yml`; `deploy.yml` can be dispatched only
  after the merge into `dev`. Where the preview's Cloudflare secret lives (the `production`
  environment only admits `main`) is decided in the S0.5 step plan.
- **Your human does:** create the Cloudflare account/project and API token, the environments
  and their secrets as documented in `docs/deployment.md`; set the required status checks on
  `dev`. I list the exact names and scopes.
- **Checks:** CI incl. the preview job green on the PR, preview URL loads; after the merge into
  `dev`: `workflow_dispatch` of `deploy.yml` on `dev` with target **preview** deploys and
  smoke-tests the placeholder (never a push to `main`).
- **Done when:** draft PR into `dev`; after merge a `dev` push produces a working preview URL and
  the dispatch test passed.

### S0.6 Release v0.1.0 — target 30 Nov

- **Branch:** release PR `dev` → `main`, title `chore(release): v0.1.0`.
- **Files:** `CHANGELOG.md` (section 0.1.0), versions in `pyproject.toml` files and
  `web/package.json`.
- **Note:** the diff against `main` removes the old project; this is intended and stated in the PR.
- **Done when:** PR opened for Socke and Juju to approve; after a human merges it, `deploy.yml`
  deploys the placeholder to production on Cloudflare, the backend job is skipped with a warning,
  the frontend smoke test passes, and the summary shows SHA and URL. Tag only on instruction.

**Phase 0 done when:** plan confirmed and in the repo, docs consistent, foundation ported, CI
green and required on `dev`, a `dev` push produces a working Cloudflare preview URL, v0.1.0
deployed (or its PR waiting for approvals).

## Phase 1 — Backend: destinations, trip windows, transit, fit API (target 14 Dec 2026)

Code steps start after T1 and the fit formula are confirmed. Step plan first, wait, then commits.

### S1.0 Reference trips for V1 — 1 Dec to 12 Dec (runs alongside) · sheet ready 23 Nov 2026 (`docs/reference_trips.md`)

- Team collects ≥ 25 cell × destination pairs per mode: transit from the naldo/DB journey planner
  at the same trip window, walk/bike from a routing website or measured trips. I prepare the pair
  list and the collection sheet by 1 Dec (branch `docs/rico-reference-trips`); results are stored
  as fixtures, never queried by tests or the pipeline.

### S1.1 T1 transit engine — target 3 Dec · decided 23 Nov 2026 (O17, OpenTripPlanner)

- **Branch:** `exp/rico-transit-engine` (spike, not merged) + `docs/rico-t1-decision`.
- **Work:** compare (a) Valhalla multimodal (does `sources_to_targets` support it in 3.9.1 or a
  newer release?), (b) r5py / R5, (c) OpenTripPlanner, or a combination. Measure on the test clip
  and, if feasible, the city: matrix cell × destination, trip-window handling (arrival time,
  night), runtime, peak memory under A4, Docker/CI fit, image size, licence, bike as access mode
  (bike + transit). Fallback: departures at nearby stops, labelled approximate. Sources cited.
- **Done when:** recommendation presented, your human said yes, recorded as an O-decision in
  `architecture.md` (version + change log), AGENTS.md rule updated.

### S1.2 D1–D4 deployment decisions — target 3 Dec · decided 23 Nov 2026 (O18–O21: team home server, Tunnel, own domain)

- **Branch:** `docs/rico-deploy-decisions`.
- **Work:** D1 bwCloud vs. Hetzner (RAM, cost within 20 €, public IP/ports, how Actions reach
  it); D2 Cloudflare Tunnel vs. Caddy on 443 + SSH deploy; D3 own domain vs. free hostnames + CORS;
  D4 frontend–API wiring and where dev previews get data. Sources cited; recommendation; ask.
- **Done when:** decisions recorded in `architecture.md`; runbook outline in `deployment.md`, so
  your human can book the server right away (I never create or book one).

### S1.3 Fit formula — target 4 Dec · proposal written 23 Nov 2026 (methodology §6), waiting for the yes

- **Branch:** `docs/rico-fit-formula`.
- **Work:** final proposal in `methodology.md`: smooth time decay around the user's "fine" time
  per destination type, importance weights, combination over modes and trip windows, weekly
  travel time, explanation selection (2–4 facts), worked examples with personas. Ask first.
  Open points from the S0.3 review: calibrate so that *s(t_d)* ≈ 0.9 (methodology M1); weight
  several campus sites by days per week instead of the mean (M7).
- **Done when:** confirmed and recorded (version + change log).

### S1.4 Data contract for results — target 5 Dec · proposal written 23 Nov 2026 (`docs/data_contract.md`), waiting for the yes

- **Branch:** `docs/rico-data-contract-results`.
- **Tables (proposal, details in the step plan):** `cells` (origin kind: populated / address),
  `districts`, `destination_types`, `destinations`, `campus_sites`, `addresses`, `stops`,
  `stop_departures` (stop × trip window), `travel_times` (cell × destination × mode × trip window:
  time and transit legs), `rent` (optional), `validation_report`; `current` views; API response
  schemas.
- **Done when:** confirmed; `docs/data_contract.md` updated.

### S1.5 Production backend and deploy — verified 8 Dec 2026 (deploy attempt 5)

- **Branch:** `feature/socke-backend-deploy`. O18–O21 are in `dev`. The API, pipeline, PostGIS,
  Valhalla and OpenTripPlanner are wired locally. Valhalla and OpenTripPlanner need their routing
  artifacts before startup.
- **Changes:** production Compose with SHA-tagged GHCR images, persistent state and an independent
  Cloudflare Tunnel project. `deploy.yml` stages the selected release, runs migrations, checks both
  public build SHAs and restores the last verified release on failure. The [server runbook](deployment.md#server-runbook-netcup-vps)
  documents bootstrap and recovery.
- **Checks:** `target=preview` covers Cloudflare preview and reporting. `target=drill` exercises
  deploy, failed smoke, recovery and PostGIS persistence in disposable runner containers.
- **Done when:** the first approved release serves the same SHA at the production frontend and
  API health endpoint. Fit and cell smoke requests follow separately.

### S1.6 Acquire: destinations, campus, addresses, GTFS windows — target 8 Dec

- **Branch:** `feature/rico-acquire-destinations`.
- **Files:** `pipeline/…/destinations.py` (from `facilities.py`), `addresses.py`, `campus.py`,
  `gtfs.py` (reference date per trip window, times > 24:00), `stages/validate.py`; config sections
  `destination_types`, `trip_windows`; tests with small fixtures.
- **Checks:** completeness (every campus site found, every hobby category ≥ 1 destination, GTFS
  covers every trip window, fails loudly otherwise); test clip run.

### S1.7 Transit engine service — target 9 Dec

- **Branch:** `feature/rico-transit-engine`.
- **Files:** compose service or pipeline step per T1 (image pinned), build inside `make refresh`
  (sequential, A4), Dockerfile if needed, recorded engine responses as test fixtures.
- **Checks:** `make refresh REACH_CONFIG=config/test_clip.yaml` builds the engine; peak memory logged.

### S1.8 Travel-time stage — target 11 Dec

- **Branch:** `feature/rico-travel-times`.
- **Files:** `stages/travel_times.py`: cell × destination × mode × trip window, nearest k per
  destination type, all campus sites; batched (blocks, prefilter, `costmatrix` for walk/bike),
  idempotent, manifest, runtime and peak memory logged.
- **Checks:** unit tests with recorded responses; plausibility checks of V2 in the stage report.

### S1.9 Publish + data-contract tests + validation — target 12 Dec

- **Branch:** `feature/rico-publish-results`.
- **Files:** `infra/db/run_schema.sql`, `stages/publish.py`, `stages/validate_results.py` (V2, V3
  checks with warn/fail limits from config), data-contract tests (`-m db`).
- **Checks:** CI db-contract job green; full test clip run publishes to `current`.

### S1.10 API — target 13 Dec

- **Branch:** `feature/rico-fit-api`.
- **Endpoints:** `GET /api/health`, `GET /api/destination-types`, `GET /api/campus-sites`,
  `GET /api/addresses?q=` (PostGIS search), `POST /api/fit` (student profile → ranked areas with
  reasons, < 500 ms for the whole city; POST bodies not logged; cache keyed on the weight vector
  only), `GET /api/cell/{id}` (all trips per mode and window), live route incl. a transit leg (*Check*).
- **Checks:** unit tests, response-time test, integration test on the test clip; `make up`
  serves the API; Dockerfiles for all backend images build in CI; `deploy.yml` smoke test extended
  with one fit request (persona) and one cell request.

### S1.11 First production data + release v0.2.0 — data verified 9 Dec 2026 · release open

- The VPS operator runs the [one-time refresh](deployment.md#pipeline-on-the-server). Scheduling
  follows in S3.1. Run `20261208T154419Z` passed input validation at 5,862.2 MB peak RSS
  with a 7 GB container limit. Computing travel times took 36,397 s at 980.5 MB peak RSS,
  result validation took 8.19 s at 1,013.2 MB, and publish took 93.02 s at 1,053.8 MB.
- V1 fixtures from S1.0 committed; first V1 numbers in `docs/validation.md`. On 8 Dec the fixture
  contained 30 planned pairs with no measured walk, bike or transit times. The configured
  naldo feed validated for the first refresh's windows and ends on 12 Dec, before the V1 dates
  of 15 and 19 Dec.
- Release PR `chore(release): v0.2.0` for Socke and Juju; after the merge `deploy.yml` deploys
  frontend and backend, smoke test incl. fit and cell request passes.

**Phase 1 done when:** `make refresh REACH_CONFIG=config/test_clip.yaml` runs end to end with
transit, `make up` serves the API, CI green, docs updated, runtime/memory in the PRs, and v0.2.0
runs in production with backend (or its PR waits for approvals).

## Phase 2 — Student web app (target 9 Jan 2027)

Starts after Phase 1 is merged into `dev`; S2.1 and the fixture-based parts of S2.2–S2.4 may start earlier because they need only the API shapes of S1.4 (API fixtures). Plan screens and components first, wait for yes. Product v1.1 (24 Nov 2026): two modes, no onboarding questionnaire.

| Step | Branch | Content | Target |
|---|---|---|---|
| S2.0 | `docs/rico-user-interviews` | user test round 1: short interview guide on destinations, defaults and wording (which destinations students expect, whether the defaults fit, what the panel should call things); your human runs the interviews; findings feed S2.1 and `docs/validation.md` | before 17 Dec |
| S2.1 | `docs/rico-app-screens` | screens and components for *Find*, *Check* and the profile panel (desktop + mobile bottom sheet), texts (EN first, DE), defaults from S2.0, D5 basemap research and decision | 17 Dec |
| S2.2 | `feature/rico-app-shell` | app shell, i18n, student profile in URL/localStorage only, API base URL from build config | 19 Dec |
| S2.3 | `feature/rico-profile-panel` | profile panel with the default profile, live update of the map, programme hint while no programme is set, personas as example profiles | 22 Dec |
| S2.4 | `feature/rico-result-map` | *Find*: MapLibre map opening with the default profile, cell fits, best areas with plain-language reasons | 30 Dec |
| S2.5 | `feature/rico-place-check` | *Check* for one place: address search in the header or pin, fit, rank in the city, trips per mode and window, optional listing rent | 3 Jan |
| S2.6 | `feature/rico-compare` | *Check* for two or three places side by side, differences in plain language incl. rent, kept in the URL | 5 Jan |
| S2.7 | `feature/rico-app-quality` | mobile-first, contrast, Playwright *Find* and *Check* mobile + desktop with API fixtures, axe without serious violations | 7 Jan |
| S2.8 | `docs/rico-user-test` | user test round 2: short app test with a task script (find a place for persona X, check an address, compare two places) for 5 students, sessions run by your human in early January; findings → changes + section in `docs/validation.md` | 9 Jan |
| S2.9 | release | `chore(release): v0.3.0` | 9 Jan |

CI checks: `npm run lint && npm run build`, Playwright, axe. No tracking or analytics.

## Phase 3 — Hardening (target 16 Jan 2027)

Production runs since v0.2.0 (S1.5, S1.11). Starts after Phase 2 is merged. Plan, wait for yes.

| Step | Branch | Content | Target |
|---|---|---|---|
| S3.1 | `feature/rico-scheduled-refresh` | scheduled `make refresh` on the server, `current` switches only after validation, failure notification, measured peak RAM during refresh | 12 Jan |
| S3.2 | `feature/rico-ops-hardening` | backups and restore test, reboot recovery, rollback drill with a deliberately broken SHA on the current release, runbook completed | 14 Jan |
| S3.3 | `docs/rico-validation-report` | `docs/validation.md` complete for V1–V8 | 16 Jan |
| S3.4 | release | `chore(release): v0.4.0` for Socke and Juju; not merged by me | 16 Jan |

Buffer until 22 Jan: fixes, final docs, `v1.0.0` release PR on instruction.

## Validation (defined in `methodology.md`, reported in `docs/validation.md`)

| # | What |
|---|---|
| V1 | Travel times vs. external reference, ≥ 25 pairs per mode, median and 90th-percentile deviation |
| V2 | Plausibility: transit ≥ walk to first stop + wait; transit never faster than straight line at bus speed; night never better than morning; bike ≤ walk for > 95 % of pairs (warn/fail limits in config) |
| V3 | Completeness: campus sites found and routable, every hobby category ≥ 1 destination, GTFS covers all trip windows |
| V4 | Sensitivity: rankings under fit parameters ±25 % and other trip windows (rank correlation); explanations match the numbers |
| V5 | Matrix vs. single route (from the archive's V10) for walk and bike |
| V6 | Users: interviews on destinations and defaults (S2.0) and the app test (S2.8) |
| V7 | Deployment: smoke-test results per release |
| V8 | Reproducibility: a teammate runs the pipeline from the README only |

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| No transit engine fits 8 GB next to Valhalla, PostGIS and API | transit mode late or approximate | sequential refresh (A4), measure in S1.1, fallback "departures at nearby stops, labelled approximate" |
| Night/weekend service not in the GTFS feed or feed expiring | trip windows fail | validity check fails loudly (S1.6); window dates configurable |
| OSM incomplete for Mensa, university sports, hobbies | missing destinations | manual tables (`campus.yaml`), completeness check V3, gaps listed in the app |
| No legal rent source | rent context missing | rent is typed in per listing in *Check* (product v1.1); the input is the first cut after bike + transit |
| Server not booked and set up soon after D1–D4 (3 Dec) | S1.5 and v0.2.0 with backend slip | runbook outline with D1–D4; S1.6–S1.10 do not depend on the server |
| Cloudflare secrets not ready in time | S0.5/S0.6 blocked | list secrets early in `deployment.md`; backend job skips without secrets |
| Two approvals for `main` over the holidays | releases wait | open release PRs early with a summary; plan reviews with Socke and Juju |
| Christmas break and exam period | Phase 2 slips | cut order: bike + transit, rent input, comparing several places; buffer week |
| 20 € budget | server time limited | D1 with costs; server only from when it is needed until after grading |
| Phase 0 in 9 days | late start of Phase 1 | docs short and factual; port as is where possible |
