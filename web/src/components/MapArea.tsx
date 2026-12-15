import { lazy, Suspense, useMemo, useState } from 'react'

import type { LonLat } from '../api/types'
import { resolveKey } from '../state/labels'
import { nearbyCells } from '../logic/nearby'
import { defaultView, type MapViewMode } from '../map/illustrated'
import type { LglBase } from '../map/lgl3d'
import { berlinTime, compass, sunPosition } from '../map/sun'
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
const TREES_KEY = 'reach.v1.trees'
const SLOPE_KEY = 'reach.v1.slope'
const SUN_KEY = 'reach.v1.sun'
const BASES: LglBase[] = ['map', 'satellite', 'topo']
/** Days of the sun view: today, or the equinoxes and solstices (month 0-based, day). */
const SUN_DAYS = { today: null, mar: [2, 21], jun: [5, 21], sep: [8, 23], dec: [11, 21] } as const
type SunDay = keyof typeof SUN_DAYS
/** Tübingen, Neckarbrücke: the sun is computed for this point (the map spans < 20 km). */
const SUN_AT = { lat: 48.519, lon: 9.057 }

/** Sun view settings: on/off (kept), time of day and day (not kept). */
function useSun() {
  const [on, setOn] = useState(() => LGL3D && storage.get(SUN_KEY) === '1')
  const now = new Date()
  const [hour, setHour] = useState(() => Math.min(21, Math.max(5, Math.round((now.getHours() + now.getMinutes() / 60) * 4) / 4)))
  const [day, setDay] = useState<SunDay>('today')
  const position = useMemo(() => {
    if (!on) return null
    const today = new Date()
    const [m, d] = SUN_DAYS[day] ?? [today.getMonth(), today.getDate()]
    return sunPosition(berlinTime(today.getFullYear(), m, d, hour), SUN_AT.lat, SUN_AT.lon)
  }, [on, hour, day])
  const toggle = () => {
    setOn(!on)
    storage.set(SUN_KEY, on ? '0' : '1')
  }
  return { on, toggle, hour, setHour, day, setDay, position }
}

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
  const chooseView = (next: MapViewMode) => {
    setView(next)
    storage.set(VIEW_KEY, next)
  }
  const [settingsOpen, setSettingsOpen] = useState(false)
  // with LGL data (N46, local only): the drawn map or the aerial image; houses on or off
  const [base, setBase] = useState<LglBase>(() => {
    const saved = storage.get(BASE_KEY) as LglBase | null
    return LGL3D && saved && BASES.includes(saved) ? saved : 'map'
  })
  const chooseBase = (next: LglBase) => {
    setBase(next)
    storage.set(BASE_KEY, next)
  }
  const [houses, setHouses] = useState(() => storage.get(HOUSES_KEY) !== '0')
  const toggleHouses = () => {
    const next = !houses
    setHouses(next)
    storage.set(HOUSES_KEY, next ? '1' : '0')
  }
  // with LGL data (N47, local only): trees from the laser scan, street gradients, sun and shadows
  const [trees, setTrees] = useState(() => storage.get(TREES_KEY) !== '0')
  const toggleTrees = () => {
    setTrees(!trees)
    storage.set(TREES_KEY, trees ? '0' : '1')
  }
  const [slope, setSlope] = useState(() => LGL3D && storage.get(SLOPE_KEY) === '1')
  const toggleSlope = () => {
    setSlope(!slope)
    storage.set(SLOPE_KEY, slope ? '0' : '1')
  }
  const sun = useSun()
  // with LGL3D builds: true once the data's manifest has loaded (production: while the server
  // still builds them, the map stays the illustrated one and offers no LGL controls)
  const [lgl, setLgl] = useState(false)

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
      toast(t('check.max', { n: MAX_PLACES }))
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
      wgHouse: t('map.lgl.wgHouse'),
      storeys: (n: number) => t('map.lgl.storeys', { n }),
    }),
    [t],
  )

  const cameraText = useMemo(
    () => ({
      left: t('map.camera.left'),
      right: t('map.camera.right'),
      up: t('map.camera.up'),
      down: t('map.camera.down'),
      north: t('map.camera.north'),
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
    // the answer of Find: the three best areas are numbered like their cards, a click shows the card
    const labels: MapMarker[] = (fit.data?.areas ?? []).flatMap((a, i) => {
      const c = cellCentre(a.best_cell_id)
      if (!c) return []
      if (i >= 3) return [{ key: `label-${a.area_id}`, point: c, text: a.name, kind: 'label' as const, title: a.name }]
      return [
        {
          key: `rank-${a.area_id}`,
          point: c,
          text: String(i + 1),
          kind: 'rank' as const,
          title: `${i + 1}. ${a.name}`,
          onClick: () => {
            showResults()
            window.setTimeout(() => document.getElementById(`area-${a.area_id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 120)
          },
        },
        { key: `label-${a.area_id}`, point: c, text: a.name, kind: 'label' as const, title: a.name },
      ]
    })
    if (state.mode === 'find') return [...listingPins, ...labels, ...pins]
    return state.places.map((p) => ({
      key: p.id,
      point: p.point,
      text: p.id,
      kind: 'pin' as const,
      title: `${t('check.place', { id: p.id })}: ${p.label ?? t('check.pin')}`,
    }))
  }, [state.mode, state.places, state.nearbyOf, fit.data, t, listingPins, showResults])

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
            trees={lgl && trees}
            onLgl={() => setLgl(true)}
            slope={lgl && slope}
            sun={lgl ? sun.position : null}
            highlight={selectedListing?.geocode_precision === 'house' ? (selectedListing.point ?? null) : null}
            lglText={lglText}
            cameraText={cameraText}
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
      {/* top left: what the map shows, and how: 2D | 3D, and with LGL data Map | Satellite | Topo */}
      <div className="map-toggles" role="group" aria-label={t('map.view.label')}>
        {(['flat', '3d'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className="map-toggle"
            aria-pressed={view === v}
            title={t(v === '3d' ? 'map.toggle.view.title' : 'map.view.flat.title')}
            onClick={() => chooseView(v)}
          >
            {t(v === '3d' ? 'map.toggle.view' : 'map.view.flat')}
          </button>
        ))}
      </div>
      {lgl && (
        <div className="map-toggles map-base" role="group" aria-label={t('map.base.label')}>
          {BASES.map((b) => (
            <button
              key={b}
              type="button"
              className="map-toggle"
              aria-pressed={base === b}
              title={t(`map.base.${b}.title`)}
              onClick={() => chooseBase(b)}
            >
              {t(`map.base.${b}`)}
            </button>
          ))}
        </div>
      )}
      {/* top right: every layer on or off, behind the gear */}
      <div className="map-settings">
        <button
          type="button"
          className="map-settings-button expand"
          aria-expanded={settingsOpen}
          aria-controls="map-settings-panel"
          aria-label={t('map.settings')}
          title={t('map.settings')}
          onClick={() => setSettingsOpen(!settingsOpen)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path
              fill="currentColor"
              d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"
              transform="translate(-1 0)"
            />
          </svg>
          <span className="expand-extra" aria-hidden="true">{t('map.settings.more')}</span>
        </button>
        {settingsOpen && (
          <div className="map-settings-panel" id="map-settings-panel" role="group" aria-label={t('map.settings')}>
            <SettingRow label={t('map.toggle.cells')} title={t('map.toggle.cells.title')} on={showCells} onClick={toggleCells} />
            <SettingRow label={t('map.toggle.houses')} title={t('map.toggle.houses.title')} on={houses} onClick={toggleHouses} />
            {lgl && (
              <>
                <SettingRow label={t('map.toggle.trees')} title={t('map.toggle.trees.title')} on={trees} onClick={toggleTrees} />
                <SettingRow label={t('map.toggle.slope')} title={t('map.toggle.slope.title')} on={slope} onClick={toggleSlope} />
                <SettingRow label={t('map.toggle.sun')} title={t('map.toggle.sun.title')} on={sun.on} onClick={sun.toggle} />
                {sun.on && <SunPanel sun={sun} />}
              </>
            )}
            {view === '3d' && <p className="map-settings-hint">{t('map.camera.hint')}</p>}
          </div>
        )}
      </div>
      {lgl && slope && (
        <div className="map-slope-legend" data-testid="slope-legend">
          <p className="map-slope-title">{t('map.slope.label')}</p>
          <p className="map-slope-ramp">
            <span><i className="slope-3" /> 3–6 %</span>
            <span><i className="slope-6" /> 6–10 %</span>
            <span><i className="slope-10" /> ≥ 10 %</span>
          </p>
          <p className="map-slope-note">{t('map.slope.note')}</p>
        </div>
      )}
      {showCells && <FitLegend />}
      <p className="map-attrib">
        {t('map.attribution')}
        {lgl && ` · ${t('map.attribution.lgl')}`}
      </p>
    </div>
  )
}

/** One layer switch of the settings panel. */
function SettingRow({ label, title, on, onClick }: { label: string; title: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className="map-setting" aria-pressed={on} title={title} onClick={onClick}>
      <span className="map-setting-box" aria-hidden="true" />
      {label}
    </button>
  )
}

/** Time of day and day of the sun view, and where the sun stands then. */
function SunPanel({ sun }: { sun: ReturnType<typeof useSun> }) {
  const { t } = useI18n()
  const h = Math.floor(sun.hour)
  const clock = `${String(h).padStart(2, '0')}:${String(Math.round((sun.hour - h) * 60)).padStart(2, '0')}`
  const p = sun.position
  return (
    <div className="map-sun" role="group" aria-label={t('map.sun.label')} data-testid="sun-panel">
      <label className="map-sun-row">
        <span>{t('map.sun.time')}</span>
        <input
          type="range"
          min={5}
          max={21.75}
          step={0.25}
          value={sun.hour}
          onChange={(e) => sun.setHour(Number(e.target.value))}
        />
        <output className="num">{clock}</output>
      </label>
      <label className="map-sun-row">
        <span>{t('map.sun.date')}</span>
        <select value={sun.day} onChange={(e) => sun.setDay(e.target.value as SunDay)}>
          {(Object.keys(SUN_DAYS) as SunDay[]).map((d) => (
            <option key={d} value={d}>
              {t(`map.sun.${d}`)}
            </option>
          ))}
        </select>
      </label>
      <p className="map-sun-state" role="status" data-testid="sun-state">
        {p && p.altitude > 0
          ? t('map.sun.state', { alt: Math.round(p.altitude), dir: t(`map.sun.dir.${compass(p.azimuth)}`) })
          : t('map.sun.below')}
      </p>
      <p className="map-sun-note">{t('map.sun.note')}</p>
    </div>
  )
}

/** Cells to outline: in Find, the better cells near a place ("better places nearby"). */
function useExtraCells(): Set<string> {
  const { state } = useStore()
  const fit = useFit()
  return useMemo(() => new Set(nearbyCells(state, fit.data?.cells)), [state, fit.data])
}
