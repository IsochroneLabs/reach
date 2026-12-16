/** Walk and bike times from several origins (the WGs of the comparison) to the own destinations. */
import { useEffect, useState } from 'react'

import type { LonLat } from '../api/types'
import { useOwnPlaces } from '../state/ownPlaces'
import { routeTo } from './ownTrips'

/** minutes by own destination id, then origin index: `{ walk, bike }` (null = no route) */
export type OwnTimes = Record<string, { walk: number | null; bike: number | null }[]>

export function useOwnTripsMany(origins: LonLat[]): OwnTimes {
  const own = useOwnPlaces()
  const key = `${origins.map((o) => o.join(',')).join(';')}|${own.map((p) => p.id).join(',')}`
  const [answer, setAnswer] = useState<{ key: string; times: OwnTimes }>({ key: '', times: {} })
  useEffect(() => {
    if (!origins.length || !own.length) return
    let live = true
    Promise.all(
      own.map((p) =>
        Promise.all(
          origins.map((o) =>
            Promise.all([routeTo(o, p, 'walk'), routeTo(o, p, 'bike')]).then(([w, b]) => ({
              walk: w?.minutes ?? null,
              bike: b?.minutes ?? null,
            })),
          ),
        ),
      ),
    ).then((all) => {
      if (live) setAnswer({ key, times: Object.fromEntries(own.map((p, i) => [p.id, all[i]])) })
    })
    return () => {
      live = false
    }
    // origins and own are in the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return answer.key === key ? answer.times : {}
}
