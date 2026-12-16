/** Live walk and bike times and routes to the student's own destinations (notes N49). */
import { useEffect, useMemo, useState } from 'react'

import { getApi } from '../api/client'
import type { LonLat } from '../api/types'
import { useOwnPlaces, type OwnPlace } from '../state/ownPlaces'
import type { RouteLine } from './listings'

export interface OwnTrip {
  place: OwnPlace
  walk: number | null
  bike: number | null
}

const MODES = ['walk', 'bike'] as const
/** answered routes by origin, target and mode: opening a WG again does not route again */
const cache = new Map<string, Promise<{ minutes: number; coordinates: LonLat[] } | null>>()

export function routeTo(origin: LonLat, place: OwnPlace, mode: (typeof MODES)[number]) {
  const key = `${origin.join(',')}|${place.point.join(',')}|${mode}`
  let p = cache.get(key)
  if (!p) {
    p = getApi()
      .then((api) => api.route(origin, place.point, mode))
      .then((f) => ({ minutes: Math.max(1, Math.round(f.properties.time_s / 60)), coordinates: f.geometry.coordinates }))
      .catch(() => {
        cache.delete(key)
        return null
      })
    cache.set(key, p)
  }
  return p
}

/** Walk and bike times (live routes) from a point to every own destination, and their lines. */
export function useOwnTrips(origin: LonLat | null | undefined): { trips: OwnTrip[]; lines: RouteLine[] } {
  const own = useOwnPlaces()
  const [answer, setAnswer] = useState<{ key: string; trips: OwnTrip[]; lines: RouteLine[] }>({
    key: '',
    trips: [],
    lines: [],
  })
  const key = origin ? `${origin.join(',')}|${own.map((p) => p.id).join(',')}` : ''
  useEffect(() => {
    if (!origin || !own.length) return
    let live = true
    Promise.all(own.map((p) => Promise.all(MODES.map((m) => routeTo(origin, p, m))))).then((all) => {
      if (!live) return
      const trips = own.map((place, i) => ({ place, walk: all[i][0]?.minutes ?? null, bike: all[i][1]?.minutes ?? null }))
      const lines = own.flatMap((p, i) =>
        MODES.flatMap((mode, j) => {
          const r = all[i][j]
          return r ? [{ key: `own:${p.id}:${mode}`, coordinates: r.coordinates, mode }] : []
        }),
      )
      setAnswer({ key, trips, lines })
    })
    return () => {
      live = false
    }
    // origin and own are in the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return useMemo(
    () => (answer.key === key && own.length ? answer : { trips: [], lines: [] }),
    [answer, key, own.length],
  )
}

