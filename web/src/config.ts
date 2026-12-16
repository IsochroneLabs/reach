/** Build-time configuration (web/AGENTS.md). */

/** Commit SHA of this build; "dev" for local builds. */
export const BUILD_SHA: string = import.meta.env.VITE_BUILD_SHA || 'dev'

/**
 * Base URL of the API without a trailing slash. Empty = no backend deployed yet (until S1.5).
 * `npm run dev` defaults to "/api", which Vite proxies to the local API.
 */
export const API_BASE: string = (
  import.meta.env.VITE_API_BASE ?? (import.meta.env.DEV ? '/api' : '')
).replace(/\/$/, '')

/**
 * Fixture mode: the app answers its data requests in the browser from hand-made sample data
 * (src/api/fixtures). On with VITE_API_FIXTURES=1 or when no API base is set. The UI then shows
 * "Sample data". The health check still goes to API_BASE when one is set.
 */
export const USE_FIXTURES: boolean = import.meta.env.VITE_API_FIXTURES === '1' || !API_BASE

/**
 * Intro screen (design.md §10): on unless the build has VITE_INTRO=0 (the Playwright build, so the
 * intro does not cover the app in the other specs; intro.spec.ts opens it with `?intro=1`).
 */
export const INTRO: boolean = import.meta.env.VITE_INTRO !== '0'

/**
 * Optional basemap style URL (D5). Empty = the bundled illustrated map at /basemap/illustrated/
 * (design.md §6.1); another style is drawn flat, without relief, houses and trees
 * (public OSM data, no third-party tile host). Must point to our own origin (A6).
 */
export const BASEMAP_STYLE: string = import.meta.env.VITE_BASEMAP_STYLE ?? ''

/**
 * LGL data (notes N46-N48): true when the dev or preview server was started with LGL3D_DIR
 * (vite.config.ts), which serves the output of scripts/make-lgl3d.py under /lgl3d/, or when the
 * build has VITE_LGL3D=1 (production: the API serves the server's data under /api/lgl3d/). The
 * map then uses the true LGL terrain, LoD2 houses and the other LGL layers once the data's
 * manifest loads; without it the map stays the illustrated one.
 */
export const LGL3D: boolean = typeof __LGL3D__ !== 'undefined' ? __LGL3D__ : false
/** Where the LGL data are: on our own origin locally, else from the API (absolute URL). */
export const LGL3D_BASE: string =
  import.meta.env.VITE_LGL3D === '1' && API_BASE ? `${API_BASE}/lgl3d/` : '/lgl3d/'
/** A file of the LGL data as an absolute URL (MapLibre's sources need one). */
export function lglUrl(path: string): string {
  return new URL(`${LGL3D_BASE}${path}`, location.origin).href
}
