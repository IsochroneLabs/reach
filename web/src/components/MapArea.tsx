import { lazy, Suspense, useMemo, useState } from 'react'

import type { LonLat } from '../api/types'
import { resolveKey } from '../state/labels'
import { nearbyCells } from '../logic/nearby'
import { defaultView, type MapViewMode } from '../map/illustrated'
import { cellCentre, cellIdAt } from '../geo/laea'
import { useI18n } from '../i18n/i18n'
import { useFit } from '../remote/fit'
import { useListings, type Poi } from '../remote/listings'
import { useRefs } from '../remote/refs'
import { LGL3D } from '../config'
import { MAX_PLACES } from '../settings'
import { useStore } from '../state/store'
import { usePanels } from '../state/panels'
import { storage } from '../state/storage'
import type { DrawCell, MapMarker } from './MapView'
import { useToast } from './Toast'
import { usePoiFacts } from './poiFacts'

const MapView = lazy(() => import('./MapView').then((m) => ({ default: m.MapView })))
const CELLS_KEY = 'reach.v1.cells'
const VIEW_KEY = 'reach.v1.view'
const BASE_KEY = 'reach.v1.base'
const HOUSES_KEY = 'reach.v1.houses'

export function FitLegend() {
  const { t } = useI18n()
  return (
    <div className="legend" aria-hidden="true">
      <strong>{t('fit.legend')}</strong>
      <div className="legend-ramp">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <i key={i} className={`legend-step step-${i}`} />
        ))}
      </div>
      <div className="legend-scale">
        <span>0 · {t('fit.legend.low')}</span>
        <span>{t('fit.legend.high')} · 100</span>
      </div>
      <div className="legend-none">
        <i /> {t('fit.legend.none')}
      </div>
    </div>
  )
}

/** The map of Find and Check: cell fits, rank markers, place pins, popups. */
export function MapArea() {
  const { t, label } = useI18n()
  const refs = useRefs()
  const fit = useFit()
  const { state, dispatch } = useStore()
  const toast = useToast()
  const listings = useListings()
  const { shown: listingsData, select: selectListing, selected: selectedListing, routes } = listings
  const [popupCell, setPopupCell] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [showCells, setShowCells] = useState(() => storage.get(CELLS_KEY) !== '0')
  const [view, setView] = useState<MapViewMode>(() => {
    const saved = storage.get(VIEW_KEY)
    return saved === '3d' || saved === 'flat' ? saved : defaultView()
  })
  const toggleView = () => {
    const next = view === '3d' ? 'flat' : '3d'
    setView(next)
    storage.set(VIEW_KEY, next)
  }
  // with LGL data (N46, local only): the drawn map or the aerial image; houses on or off
  const [base, setBase] = useState<'map' | 'satellite'>(() =>
    LGL3D && storage.get(BASE_KEY) === 'satellite' ? 'satellite' : 'map',
  )
  const chooseBase = (next: 'map' | 'satellite') => {
    setBase(next)
    storage.set(BASE_KEY, next)
  }
  const [houses, setHouses] = useState(() => storage.get(HOUSES_KEY) !== '0')
  const toggleHouses = () => {
    const next = !houses
    setHouses(next)
    storage.set(HOUSES_KEY, next ? '1' : '0')
  }

  const toggleCells = () => {
    const next = !showCells
    setShowCells(next)
    storage.set(CELLS_KEY, next ? '1' : '0')
  }

  // opening a WG hides the fit cells so the streets, outlines and routes are readable; closing
  // restores the student's grid preference. Turning the grid back on while the WG is open sticks
  // (state adjusted during render, https://react.dev/learn/you-might-not-need-an-effect).
  const selectedId = listings.selected?.listing_id ?? null
  const [gridSeenFor, setGridSeenFor] = useState<string | null>(selectedId)
  const [gridBefore, setGridBefore] = useState<boolean | null>(null)
  if (gridSeenFor !== selectedId) {
    setGridSeenFor(selectedId)
    if (selectedId && showCells) {
      setGridBefore(true)
      setShowCells(false)
    } else if (!selectedId && gridBefore) {
      setShowCells(gridBefore)
      setGridBefore(null)
    }
  }

  const extra = useExtraCells()
  const cells: DrawCell[] = useMemo(() => {
    if (!fit.data || fit.noWeight) return []
    return Object.entries(fit.data.cells).map(([id, [f]]) => ({ id, fit: f, outline: extra.has(id) }))
  }, [fit.data, fit.noWeight, extra])

  const addPlace = (cellId: string, point: LonLat, label: string | null) => {
    if (state.places.length >= MAX_PLACES) {
      toast(t('check.max'))
      return
    }
    dispatch({ type: 'addPlace', place: { point, cellId, label } })
  }

  // every place of the student's destination types and sport/hobby categories, as pins with a
  // symbol and the same card as a trip (N42); with favourite supermarkets only those (F2.5)
  const poiFacts = usePoiFacts()
  const places: Poi[] = useMemo(() => {
    if (refs.kind !== 'ok') return []
    const keys = Object.entries(state.profile.destinations).filter(([, v]) => v.importance > 0).map(([k]) => k)
    const types = new Set(keys.filter((k) => !k.includes(':') && k !== 'campus_site'))
    const categories = new Set(keys.filter((k) => k.includes(':')))
    const favourites = types.has('grocery') ? (state.profile.labels?.grocery ?? []) : []
    const name = (key: string) => {
      const r = resolveKey(key, refs.refs.types)
      return r ? label(r.name) : key
    }
    return refs.refs.places
      .filter((p) =>
        p.destination_type === 'grocery' && favourites.length
          ? p.labels.some((l) => favourites.includes(l))
          : types.has(p.destination_type) || p.labels.some((l) => categories.has(`${p.destination_type}:${l}`)),
      )
      .map((p) => {
        const category = p.labels.find((l) => categories.has(`${p.destination_type}:${l}`))
        const kind = name(category ? `${p.destination_type}:${category}` : p.destination_type)
        return {
          ...poiFacts(p),
          key: `place|${p.destination_id}`,
          point: p.point,
          name: p.name ?? p.source_name ?? kind,
          detail: kind,
          campus: false,
          icon: p.destination_type,
          destinationId: p.destination_id,
        }
      })
  }, [refs, state.profile, label, poiFacts])

  // the programme's teaching buildings get the stronger outline and their share of campus time on
  // the building card (F3.4/F4.5, N31/N35); without a programme, the default campus mix
  const universityShares = useMemo(() => {
    const out: Record<string, number> = {}
    if (refs.kind !== 'ok') return out
    const programme = state.profile.programme
      ? refs.refs.programmes.find((p) => p.programme === state.profile.programme)
      : undefined
    if (programme) {
      const shares = programme.shares ?? programme.sites.map(() => 1 / programme.sites.length)
      programme.sites.forEach((id, i) => (out[id] = shares[i] ?? 0))
      return out
    }
    for (const s of refs.refs.sites) if ((s.default_share ?? 0) > 0) out[s.site_id] = s.default_share!
    return out
  }, [refs, state.profile.programme])
  const buildingText = useMemo(
    () => ({
      close: t('poi.close'),
      share: (n: number) =>
        t(state.profile.programme ? 'map.building.share' : 'map.building.shareDefault', { n }),
      shareArea: (n: number) =>
        t(state.profile.programme ? 'map.building.shareArea' : 'map.building.shareAreaDefault', { n }),
      teaching: t('map.building.teaching'),
      institutes: t('map.building.institutes'),
    }),
    [t, state.profile.programme],
  )
  const lglText = useMemo(
    () => ({
      close: t('poi.close'),
      building: t('map.lgl.building'),
      height: (m: string) => t('map.lgl.height', { m }),
      ridge: (m: string) => t('map.lgl.ridge', { m }),
      eave: (m: string) => t('map.lgl.eave', { m }),
      ground: (m: string) => t('map.lgl.ground', { m }),
      roof: t('map.lgl.roof'),
      source: t('map.lgl.source'),
    }),
    [t],
  )

  // open WG-Gesucht ads in Find (F4.7): one square per listing with a point, all of them (N33);
  // a click opens the WG's detail in the results column, the open one is drawn inverted
  const { showResults } = usePanels()
  const listingPins: MapMarker[] = useMemo(() => {
    if (!listingsData) return []
    const selectedId = selectedListing?.listing_id
    // the filter thins out the map (N34), but the open WG stays even when it no longer passes
    const list =
      selectedListing && !listingsData.some((l) => l.listing_id === selectedId)
        ? [...listingsData, selectedListing]
        : listingsData
    const kindKey = { wg_room: 'listings.kind.wg_room', studio: 'listings.kind.studio', flat: 'listings.kind.flat' } as const
    return list
      .filter((l) => l.point)
      .map((l) => {
        const eur = l.rent_total_eur ?? l.rent_cold_eur
        const facts = [
          eur != null ? t('listings.eur', { eur }) : t('listings.noRent'),
          l.size_m2 != null ? t('listings.sizeValue', { size: l.size_m2 }) : null,
          l.household_size != null ? t('listings.householdValue', { n: l.household_size }) : null,
        ]
        return {
          key: `listing-${l.listing_id}`,
          point: l.point!,
          text: t('listings.marker'),
          kind: 'listing' as const,
          title: [l.title ?? t('listings.untitled'), eur != null ? t('listings.eur', { eur }) : null]
            .filter(Boolean)
            .join(' · '),
          selected: l.listing_id === selectedId,
          card: {
            photo: l.image_urls?.[0],
            title: l.title ?? t('listings.untitled'),
            lines: [
              [t(kindKey[l.kind]), l.district].filter(Boolean).join(' · '),
              facts.filter(Boolean).join(' · '),
              l.fit != null ? `${t('find.area.fit')}: ${l.fit}` : '',
            ].filter(Boolean),
            hint: t('listings.mapHint'),
          },
          onClick: () => {
            selectListing(l.listing_id)
            showResults()
          },
        }
      })
  }, [listingsData, selectListing, selectedListing, showResults, t])

  const markers: MapMarker[] = useMemo(() => {
    const pins: MapMarker[] = state.places
      .filter((p) => state.mode === 'check' || p.id === state.nearbyOf)
      .map((p) => ({
        key: `pin-${p.id}`,
        point: p.point,
        text: p.id,
        kind: 'pin' as const,
        title: `${t('check.place', { id: p.id })}: ${p.label ?? t('check.pin')}`,
      }))
    const labels: MapMarker[] = (fit.data?.areas ?? []).flatMap((a) => {
      const c = cellCentre(a.best_cell_id)
      return c ? [{ key: `label-${a.area_id}`, point: c, text: a.name, kind: 'label' as const, title: a.name }] : []
    })
    if (state.mode === 'find') return [...listingPins, ...labels, ...pins]
    return state.places.map((p) => ({
      key: p.id,
      point: p.point,
      text: p.id,
      kind: 'pin' as const,
      title: `${t('check.place', { id: p.id })}: ${p.label ?? t('check.pin')}`,
    }))
  }, [state.mode, state.places, state.nearbyOf, fit.data, t, listingPins])

  const popupData = popupCell && fit.data?.cells[popupCell]
  const popup =
    state.mode === 'find' && popupCell && popupData
      ? {
          point: cellCentre(popupCell)!,
          onClose: () => setPopupCell(null),
          content: (
            <div className="cell-popup" data-testid="cell-popup">
              <p className="cell-popup-fit">
                <strong>{t('find.cell.fit', { fit: popupData[0] ?? '–' })}</strong>
              </p>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  setPopupCell(null)
                  addPlace(popupCell, cellCentre(popupCell)!, null)
                }}
              >
                {t('find.cell.check')}
              </button>
            </div>
          ),
        }
      : null

  const onMapClick = (point: LonLat, cellId: string | null) => {
    if (state.mode === 'find') {
      setPopupCell(cellId)
      return
    }
    addPlace(cellId ?? cellIdAt(point), point, null)
  }

  const bounds = refs.kind === 'ok' ? refs.refs.meta.bounds : null
  return (
    <div className="map-wrap" data-testid="map">
      {bounds && !failed && (
        <Suspense fallback={null}>
          <MapView
            bounds={bounds}
            cells={cells}
            showCells={showCells}
            view={view}
            markers={markers}
            routes={routes}
            pois={listings.pois}
            places={places}
            poiText={{
              close: t('poi.close'),
              website: t('poi.website'),
              more: t('poi.more'),
              hours: t('poi.hours'),
              hoursSource: t('poi.hoursSource'),
              source: t('poi.source'),
              photoPrev: t('poi.photoPrev'),
              photoNext: t('poi.photoNext'),
              choose: t('poi.choose'),
              avoid: t('poi.avoid'),
            }}
            universityShares={universityShares}
            buildingText={buildingText}
            base={base}
            houses={houses}
            lglText={lglText}
            focus={selectedListing?.point ?? state.focus}
            label={t('map.label')}
            popup={popup}
            onMapClick={onMapClick}
            onReady={() => setLoaded(true)}
            onFail={() => setFailed(true)}
          />
        </Suspense>
      )}
      {(!bounds || failed) && <div className="map-placeholder" />}
      {!loaded && !failed && <p className="map-status">{t('map.loading')}</p>}
      {failed && <p className="map-status">{t('map.failed')}</p>}
      {loaded && fit.updating && (
        <p className="map-status" role="status">
          {t('status.updating')}
        </p>
      )}
      {loaded && state.mode === 'check' && state.places.length < MAX_PLACES && (
        <p className="map-hint">{t('map.pinHint')}</p>
      )}
      <div className="map-toggles" role="group" aria-label={t('map.toggles')}>
        <button
          type="button"
          className="map-toggle"
          aria-pressed={showCells}
          title={t('map.toggle.cells.title')}
          onClick={toggleCells}
        >
          {t('map.toggle.cells')}
        </button>
        <button
          type="button"
          className="map-toggle"
          aria-pressed={view === '3d'}
          title={t('map.toggle.view.title')}
          onClick={toggleView}
        >
          {t('map.toggle.view')}
        </button>
        <button
          type="button"
          className="map-toggle"
          aria-pressed={houses}
          title={t('map.toggle.houses.title')}
          onClick={toggleHouses}
        >
          {t('map.toggle.houses')}
        </button>
      </div>
      {LGL3D && (
        <div className="map-toggles map-base" role="group" aria-label={t('map.base.label')}>
          {(['map', 'satellite'] as const).map((b) => (
            <button
              key={b}
              type="button"
              className="map-toggle"
              aria-pressed={base === b}
              title={t(b === 'map' ? 'map.base.map.title' : 'map.base.satellite.title')}
              onClick={() => chooseBase(b)}
            >
              {t(b === 'map' ? 'map.base.map' : 'map.base.satellite')}
            </button>
          ))}
        </div>
      )}
      {showCells && <FitLegend />}
      <p className="map-attrib">
        {t('map.attribution')}
        {LGL3D && ` · ${t('map.attribution.lgl')}`}
      </p>
    </div>
  )
}

/** Cells to outline: in Find, the better cells near a place ("better places nearby"). */
function useExtraCells(): Set<string> {
  const { state } = useStore()
  const fit = useFit()
  return useMemo(() => new Set(nearbyCells(state, fit.data?.cells)), [state, fit.data])
}
