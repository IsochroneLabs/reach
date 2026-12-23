import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { getApi } from '../api/client'
import { ApiError, type Listing, type LonLat, type Mode } from '../api/types'
import { applyFilter } from '../logic/listingFilter'
import { FIT_DEBOUNCE_MS } from '../settings'
import { normalise, profileKey, type StudentProfile } from '../state/profile'
import { useStore } from '../state/store'
import { useWgFilter } from '../state/wgFilter'
import { useRefs } from './refs'

/** One live route line drawn on the map (F4.5): walk or bike only. */
export interface RouteLine {
  key: string
  coordinates: LonLat[]
  mode: Mode
}

/** One destination of the selected listing's trips, labelled on the map (N29). */
export interface Poi {
  key: string
  point: LonLat
  name: string
  /** e.g. "12 min by bike" */
  detail: string
  campus: boolean
  /** the destination type whose symbol the pin shows (N42) */
  icon?: string
  /** the place behind the marker, so a place pin is not drawn twice (N42) */
  destinationId?: string
  /** open at the time of the trip window; undefined = unknown */
  open?: boolean
  /** more facts for the info card on hover or click (opening hours, access, …), worded */
  lines: string[]
  website?: string
  /** opening hours, one worded line per OSM rule */
  hours?: string[]
  /** rating 0–5 for the stars, and its worded text with the number of reviews (N33) */
  rating?: number
  ratingLabel?: string
  /** reviews with 1 to 5 stars (N52) */
  ratingCounts?: number[]
  /** photo URLs, absolute or below the API base; the card pages through them (N40) */
  photos?: string[]
  /** "open / closed at your trip time", worded; undefined = unknown */
  openLabel?: string
  /** credit link for photo and rating */
  source?: string
  /** address of the place (N40) */
  address?: string
  /** Google's category and business status, as Google writes them (N40) */
  category?: string
  businessStatus?: string
  /** the opening hours come from Google Maps, not from OpenStreetMap (N40) */
  hoursFromSource?: boolean
  /** the places of the same type the student can pick instead (N34); undefined for the campus */
  choices?: { id: string; label: string; current: boolean }[]
  onChoose?: (id: string) => void
  onAvoid?: () => void
}

export interface ListingsState {
  /** current listings with the fit of their cell, best first; null while loading */
  data: Listing[] | null
  /** the listings that pass the student's filter, in the chosen order (N34); null while loading */
  shown: Listing[] | null
  updating: boolean
  error: string | null
  selected: Listing | null
  select: (id: string | null) => void
  retry: () => void
  /** routes of the selected listing's fastest trips, drawn by the map */
  routes: RouteLine[]
  setRoutes: (lines: RouteLine[]) => void
  /** destinations of those trips, drawn as labelled markers */
  pois: Poi[]
  setPois: (pois: Poi[]) => void
}

const Ctx = createContext<ListingsState | null>(null)

/**
 * Current WG-Gesucht listings (F4.6/F4.7), loaded once per profile and debounced like the fit
 * request. They are the primary Find result: no toggle. A listing's numbers in the list are the
 * values of its 100 m cell; the detail routes the point (F4.5).
 */
export function ListingsProvider({ children }: { children: ReactNode }) {
  const refs = useRefs()
  const { state } = useStore()
  const [data, setData] = useState<{ items: Listing[]; key: string } | null>(null)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [routes, setRoutesState] = useState<RouteLine[]>([])
  const [pois, setPoisState] = useState<Poi[]>([])
  const [attempt, setAttempt] = useState(0)
  const cache = useRef(new Map<string, Listing[]>())
  const seq = useRef(0)

  const types = refs.kind === 'ok' ? refs.refs.types : null
  const key = types ? profileKey(state.profile, types) : null

  useEffect(() => {
    if (!types || !key) return
    const hit = cache.current.get(key)
    if (hit) {
      setData({ items: hit, key })
      setUpdating(false)
      setError(null)
      return
    }
    const body: StudentProfile = normalise(state.profile, types)
    const ctrl = new AbortController()
    const my = ++seq.current
    setUpdating(true)
    const timer = setTimeout(async () => {
      try {
        const api = await getApi()
        const items = await api.listings(body, ctrl.signal)
        if (my !== seq.current) return
        cache.current.set(key, items)
        setData({ items, key })
        setError(null)
        setUpdating(false)
      } catch (e) {
        if (ctrl.signal.aborted || my !== seq.current) return
        setUpdating(false)
        const message = e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e)
        setError(message)
      }
    }, FIT_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
    // state.profile is covered by key; attempt re-runs after an error
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, types, attempt])

  const select = useCallback((id: string | null) => {
    setSelectedId(id)
    setRoutesState([])
    setPoisState([])
  }, [])
  const setRoutes = useCallback((lines: RouteLine[]) => setRoutesState(lines), [])
  const setPois = useCallback((items: Poi[]) => setPoisState(items), [])
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  // do not show a listing from a previous answer after the profile changed
  const items = data && data.key === key ? data.items : null
  const selected = items?.find((l) => l.listing_id === selectedId) ?? null
  const filter = useWgFilter()
  const shown = useMemo(() => (items ? applyFilter(items, filter) : null), [items, filter])

  const value: ListingsState = {
    data: items,
    shown,
    updating,
    error,
    selected,
    select,
    retry,
    routes,
    setRoutes,
    pois,
    setPois,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useListings(): ListingsState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useListings outside ListingsProvider')
  return v
}
