import { useEffect, useState } from 'react'

import { getApi } from '../api/client'
import type { Trip } from '../api/types'
import { useI18n } from '../i18n/i18n'
import { useCellDetails, type CellState } from '../remote/cells'
import { useListings, type RouteLine } from '../remote/listings'
import { useOwnTrips } from '../remote/ownTrips'
import type { Place } from '../state/profile'
import { MAX_PLACES } from '../settings'
import { PLACE_IDS } from '../state/profile'
import { useStore } from '../state/store'
import { AddressSearch } from './AddressSearch'
import { CompareView } from './CompareView'
import { ListingPicker } from './ListingPicker'
import { PlaceCard } from './PlaceCard'

/** Check: one card per place; from two places the comparison on top (docs/app_screens.md §1.3–1.4). */
export function CheckResults() {
  const { t } = useI18n()
  const { state } = useStore()
  const cells = useCellDetails(state.places, state.profile)
  const last = state.places[state.places.length - 1]
  useCheckRoutes(last, last ? cells[last.id] : undefined)
  return (
    <section className="results" aria-labelledby="check-title">
      <h2 id="check-title">{t('check.title')}</h2>
      <ListingPicker />
      {!state.places.length && <p className="empty">{t('check.empty')}</p>}
      {state.places.length > 1 && <CompareView places={state.places} cells={cells} />}
      <div className={state.places.length > 1 ? 'place-grid' : undefined}>
        {state.places.map((p) => (
          <PlaceCard key={p.id} place={p} cell={cells[p.id]} />
        ))}
      </div>
      {state.places.length > 0 && state.places.length < MAX_PLACES && (
        <p className="muted small add-hint">{t('check.add.hint', { id: PLACE_IDS[state.places.length] })}</p>
      )}
      <section className="own-address" aria-labelledby="own-address-title">
        <h3 id="own-address-title">{t('compare.own.title')}</h3>
        <p className="muted small">{t('compare.own.hint')}</p>
        <AddressSearch label={t('compare.own.title')} placeholder={t('own.placeholder')} />
      </section>
      <p className="muted small">{t('compare.own.destinations')}</p>
    </section>
  )
}

const NO_LINES: RouteLine[] = []

/**
 * The routes of the newest place on the map (N49): along the streets (Valhalla) to each of its
 * destinations, by bike where the profile has it, else on foot, and to the own destinations.
 */
function useCheckRoutes(place: Place | undefined, cell: CellState | undefined) {
  const { setRoutes } = useListings()
  const own = useOwnTrips(place?.point)
  const [answer, setAnswer] = useState<{ key: string; lines: RouteLine[] }>({ key: '', lines: [] })
  const detail = cell?.kind === 'ok' ? cell.detail : null
  const key = place && detail ? `${place.point.join(',')}|${detail.trips.map((t) => `${t.destination_id}:${t.mode}`).join('|')}` : ''
  const tripLines = answer.key === key ? answer.lines : NO_LINES
  useEffect(() => {
    if (!place || !detail) return
    // one line per destination type: the bike trip if there is one, else the walk trip
    const best = new Map<string, Trip>()
    for (const tr of detail.trips) {
      if ((tr.mode !== 'walk' && tr.mode !== 'bike') || tr.minutes == null) continue
      const have = best.get(tr.destination_type)
      if (!have || (have.mode === 'walk' && tr.mode === 'bike')) best.set(tr.destination_type, tr)
    }
    let live = true
    getApi().then((api) =>
      Promise.all(
        [...best.values()].map((tr) =>
          api
            .route(place.point, tr.destination_id, tr.mode as 'walk' | 'bike')
            .then((f) => ({ key: `${tr.destination_type}:${tr.destination_id}`, coordinates: f.geometry.coordinates, mode: tr.mode }))
            .catch(() => null),
        ),
      ).then((lines) => {
        if (live) setAnswer({ key, lines: lines.filter((l): l is RouteLine => l !== null) })
      }),
    )
    return () => {
      live = false
    }
    // the key holds the place and its trips
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    setRoutes([...tripLines, ...own.lines])
  }, [tripLines, own.lines, setRoutes])
  useEffect(() => () => setRoutes([]), [setRoutes])
}
