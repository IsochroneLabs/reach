/**
 * Frontend-only settings (docs/app_screens.md §4). The API never reads them, so they live here
 * and not in config/config.yaml.
 */

/** Wait after the last profile change before a fit or cell request is sent. */
export const FIT_DEBOUNCE_MS = 300
/** Fit responses kept in memory, keyed by the normalised profile. */
export const FIT_CACHE_SIZE = 10
/** Wait after the last keystroke before the address search is sent. */
export const SEARCH_DEBOUNCE_MS = 250
/** Places in Check (product v1.1: up to three). */
export const MAX_PLACES = 3
/** "Better places nearby": radius around a place, metres (EPSG:3035). */
export const NEARBY_RADIUS_M = 1500
/** Fit difference below which two places count as "about equal". */
export const FIT_EQUAL_DELTA = 3
/** Application text (F4.8): longer drafts are flagged; WG-Gesucht first messages are short. */
export const APPLICATION_MAX_CHARS = 1200
/** Hobbies named in an application text at most. */
export const APPLICATION_MAX_HOBBIES = 3
/** Illustrated map, 3D view (design.md §6.1): camera pitch in degrees. */
export const MAP_3D_PITCH = 62
/** Illustrated map, 3D view: bearing in degrees; −24 lets the Neckar run across the city. */
export const MAP_3D_BEARING = -24
/** Illustrated map: zoom steps closer when the view tilts to 3D (and back when it turns flat). */
export const MAP_3D_ZOOM_IN = 0.7
/** Undo window after removing a destination from the profile, ms (design.md §10). */
export const UNDO_MS = 4000
/**
 * Clusters of the "Add destination" menu (Hick's law): plain destination types grouped by purpose,
 * so a student opens one cluster instead of scanning one long list. Container types (sport, hobby)
 * are clusters of their own; a type that is in no cluster goes to `more`.
 */
export const DESTINATION_CLUSTERS: { id: string; types: string[] }[] = [
  { id: 'study', types: ['campus_site', 'mensa', 'library', 'university_sports'] },
  { id: 'daily', types: ['grocery', 'pharmacy', 'doctor', 'main_station'] },
  { id: 'free', types: ['park', 'nightlife', 'cinema_theatre', 'place_of_worship'] },
]
