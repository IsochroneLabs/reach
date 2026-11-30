# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

- Listings (F4.2): parser for WG-Gesucht ad and search pages with the field spec of the data contract (contact data stripped, partial results with warnings instead of errors) and five anonymised fixtures
- Application text (F4.8, building block): drafts in German and English in three tones from the student's profile, the listing and up to five personal lines kept only in `localStorage`; gaps stay visible in [brackets]
- Design *Atelier* for *Find* and *Check* (F1.3): fit as a large mono number, ranks and reasons as indexed lists, modes as text tags, hairline trips table, monochrome seven-step fit ramp with hatched no-data cells and a square legend
- Design *Atelier* in the web app (F1.2): tokens of `docs/design.md` (one ink, greys, hairlines, radius 0, no shadows), self-hosted Host Grotesk and IBM Plex Mono (SIL OFL 1.1, 112 KB), restyled header, profile panel, bottom sheet, toast and notices; text instead of icons in the header and mode toggles
- Profile panel (F2.5): favourite supermarkets (brands and kinds of shop, nearest of them counts) and sport/hobby categories as destinations of their own (importance and fine time, no trips per week); choice in the link (`g:` part, `sport:tennis` keys), chosen places on the map; sample data with labels
- Routing targets per cell (F2.3 building block): nearest k per destination type and per offered label, deduplicated, wider candidate set for transit; config `nearest_k_label` and `transit_candidate_factor`
- Destination labels in `validate` (F2.2): supermarket brands and groups, 25 sport and 4 hobby categories and religions from OSM, same-label features within 75 m or one sports centre merged; `validate/destination_labels.parquet` and label counts with check V10 in report part 1
- *Check* compare (S2.6): two or three places side by side with the differences in plain language (fit, weekly travel time against rent, largest per-destination gaps), shareable link with rents only on request
- *Check* for one place (S2.5): address search or pin, fit, rank in the city, weekly travel time, trips by mode and trip window with bus details, optional listing rent kept in the browser, "better places nearby" in *Find*
- *Find* (S2.4): MapLibre map with the cell fits, legend, rank markers and a cell popup; the three best areas with reasons, weekly travel time and data date; "Check here" opens *Check*
- Profile panel (S2.3): programme hint, modes, destinations with importance, fine time and trips per week, example profiles with undo; every change recolours the results
- Web app shell (S2.2): typed API client with a fixture mode on sample data of Tübingen, English/German texts, header with Find/Check switch and address search, responsive layout with a bottom sheet on phones, student profile and places in the URL hash and `localStorage`; default campus mix `campus.default_mix` (Tal + Morgenstelle)
- Screen plan for the web app (S2.1, draft): screens for *Find* and *Check* on desktop and mobile, components, state in the URL hash and `localStorage`, fit request flow, texts EN/DE, basemap options (D5) and default campus mix proposals (`docs/app_screens.md`)
- Product v1.1: two modes *Find* and *Check* instead of U1–U3, map with a default profile and a profile panel instead of an onboarding questionnaire, rent typed in per listing (never in the fit), English first (`docs/product.md`, plan Phase 2, glossary, personas)
- Transit engine decided (T1 → O17): OpenTripPlanner 2.10 for transit and bike + transit; transit time includes the wait at home (M6); bike + transit parks the bike (M5)
- Settled Cloudflare Workers static assets for the frontend and documented the current static asset billing model.
- Emptied dev for the rebuild; old project archived in archive/2026-11-21-planner (21 Nov 2026)
- Implementation plan for the student rebuild with phases, steps, releases and risks (`docs/implementation_plan.md`)
- Foundation ported from the archive (S0.4): uv workspace, pipeline stages acquire → validate (reference date per trip window) → tiles → publish → cleanup, PostGIS roles and run-schema subset, API skeleton with health (build SHA) and CORS allowlist, compose, Makefile, API and pipeline images, folder rules and CONTRIBUTING
- Walking skeleton (S0.5): web placeholder (name, build SHA, API health) with Playwright smoke tests; `ci.yml` (python, db-contract, web, docker-build, Cloudflare previews) and `deploy.yml` (CI on the SHA → GHCR images → Cloudflare Worker with static assets → backend skipped until S1.5 → smoke test → rollback + team webhook → summary)
- OSM source URL updated to Geofabrik's new extract path (old path returns 404)
- Sources of truth for the student rebuild: glossary, AGENTS.md, README, product, architecture and methodology drafts (fit formula, T1 and D1–D5 open), deployment, data contract, notes, OSM tagging; draft config with routing profiles, trip windows, destination types, campus sites and personas
