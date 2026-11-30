import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { GeoJSONSource, Map as MlMap, MapMouseEvent, Marker, Popup } from 'maplibre-gl'
// MapLibre 6 looks for its worker next to its own module; the bundle moves it, so pass the URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

import type { LonLat } from '../api/types'
import type { Poi, RouteLine } from '../remote/listings'
import { API_BASE, BASEMAP_STYLE } from '../config'
import { cellRing } from '../geo/laea'

/** One cell to draw: fit (null = no data) and whether it is highlighted. */
export interface DrawCell {
  id: string
  fit: number | null
  outline?: boolean
}

export interface MapMarker {
  key: string
  point: LonLat
  text: string
  kind: 'rank' | 'pin' | 'label' | 'poi' | 'listing'
  title: string
  /** the open WG: drawn inverted */
  selected?: boolean
  /** hover card of a WG marker (N34): photo, title, facts, and what a click does */
  card?: { photo?: string; title: string; lines: string[]; hint: string }
  onClick?: () => void
}

// Monochrome fit ramp, low → high (docs/design.md §6; same values as --fit-0 … --fit-6 in index.css).
const RAMP = ['#efefef', '#d2d2d2', '#b0b0b0', '#8c8c8c', '#686868', '#444444', '#1c1c1c']
const WASH = '#f1f1ef'
const HATCH_INK = '#666666'

/** Self-hosted streets, water, rail and green spaces (D5); cells are drawn on top. */
const DEFAULT_BASEMAP = '/basemap/style.json'

/** 6 px tile with one 45° line: cells without a fit are hatched, not coloured. */
function hatchImage(): ImageData {
  const n = 6
  const c = document.createElement('canvas')
  c.width = c.height = n
  const g = c.getContext('2d')!
  g.strokeStyle = HATCH_INK
  g.lineWidth = 1
  g.beginPath()
  g.moveTo(0, n)
  g.lineTo(n, 0)
  g.stroke()
  return g.getImageData(0, 0, n, n)
}

function toGeoJson(cells: DrawCell[]) {
  return {
    type: 'FeatureCollection' as const,
    features: cells.flatMap((c) => {
      const ring = cellRing(c.id)
      if (!ring) return []
      return [
        {
          type: 'Feature' as const,
          id: undefined,
          properties: { id: c.id, fit: c.fit ?? -1, outline: c.outline ? 1 : 0 },
          geometry: { type: 'Polygon' as const, coordinates: [ring] },
        },
      ]
    }),
  }
}

/**
 * MapLibre map (lazy-loaded). Draws cells as 100 m squares from their ids, markers for ranks and
 * places, and a popup whose content is rendered by React. Knows nothing about Find or Check.
 */
export function MapView({
  bounds,
  cells,
  showCells,
  markers,
  routes,
  pois,
  poiText,
  universityShares,
  buildingText,
  focus,
  label,
  popup,
  onMapClick,
  onReady,
  onFail,
}: {
  bounds: [LonLat, LonLat] | null
  cells: DrawCell[]
  /** false = hide the 100 m grid and its legend (the map toggle) */
  showCells: boolean
  markers: MapMarker[]
  /** live walk/bike routes of the selected listing (F4.5) */
  routes: RouteLine[]
  /** destinations of the selected listing's trips, labelled (N29) */
  pois: Poi[]
  /** words of the POI info card in the current language */
  poiText: {
    close: string
    website: string
    more: string
    hours: string
    hoursSource: string
    source: string
    photoPrev: string
    photoNext: string
    choose: string
    avoid: string
  }
  /** teaching buildings of the profile's programme (N31) → share of campus time; these get the
   * stronger outline and their share on the building card */
  universityShares: Record<string, number>
  /** words of the building card (N35) */
  buildingText: {
    close: string
    share: (percent: number) => string
    shareArea: (percent: number) => string
    teaching: string
    institutes: string
  }
  focus: LonLat | null
  label: string
  popup: { point: LonLat; content: ReactNode; onClose: () => void } | null
  onMapClick: (point: LonLat, cellId: string | null) => void
  onReady?: () => void
  onFail?: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<MlMap | null>(null)
  const ml = useRef<typeof import('maplibre-gl') | null>(null)
  const markerObjs = useRef<Marker[]>([])
  const poiObjs = useRef<Marker[]>([])
  const resizeObs = useRef<ResizeObserver | null>(null)
  const poiPopup = useRef<Popup | null>(null)
  const [poiHover, setPoiHover] = useState<string | null>(null)
  const [poiPinned, setPoiPinned] = useState<string | null>(null)
  const popupObj = useRef<Popup | null>(null)
  const [popupEl] = useState(() => document.createElement('div'))
  const [ready, setReady] = useState(false)
  const clickRef = useRef(onMapClick)
  const buildingRef = useRef<(props: Record<string, unknown>, point: LonLat) => void>(() => {})
  const closeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    clickRef.current = onMapClick
    closeRef.current = popup?.onClose ?? null
  })

  // create once
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const lib = await import('maplibre-gl')
        await import('maplibre-gl/dist/maplibre-gl.css')
        if (cancelled || !box.current) return
        ml.current = lib
        lib.setWorkerUrl(workerUrl)
        const m = new lib.Map({
          container: box.current,
          style: BASEMAP_STYLE || DEFAULT_BASEMAP,
          bounds: bounds ?? undefined,
          // phones: keep the cells above the bottom sheet (peek ≈ 32 % of the height)
          fitBoundsOptions: {
            padding: window.innerWidth < 768 ? { top: 56, left: 12, right: 12, bottom: Math.round(window.innerHeight * 0.34) } : 24,
          },
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          maxZoom: 17,
          minZoom: 11,
        })
        m.touchZoomRotate.disableRotation()
        m.addControl(new lib.NavigationControl({ showCompass: false }), 'top-right')
        m.getCanvas().setAttribute('aria-label', label)
        m.on('load', () => {
          // university buildings of the OSM extract, below the cells; the outlines go above
          m.addSource('university', { type: 'geojson', data: '/basemap/university.geojson' })
          m.addLayer({
            id: 'university-fill',
            type: 'fill',
            source: 'university',
            paint: { 'fill-color': '#111111', 'fill-opacity': 0.05 },
          })
          m.addLayer({
            id: 'university-fill-active',
            type: 'fill',
            source: 'university',
            filter: ['in', ['get', 'site'], ['literal', []]],
            paint: { 'fill-color': '#111111', 'fill-opacity': 0.12 },
          })
          m.addSource('cells', { type: 'geojson', data: toGeoJson([]) })
          m.addImage('hatch', hatchImage())
          m.addLayer({
            id: 'cells-fill',
            type: 'fill',
            source: 'cells',
            paint: {
              // seven steps, not a gradient: the legend shows the same squares
              'fill-color': ['step', ['get', 'fit'], WASH, 0, RAMP[0], 15, RAMP[1], 29, RAMP[2], 43, RAMP[3], 58, RAMP[4], 72, RAMP[5], 86, RAMP[6]],
              'fill-opacity': ['case', ['<', ['get', 'fit'], 0], 0, 0.85],
            },
          })
          m.addLayer({
            id: 'cells-nodata',
            type: 'fill',
            source: 'cells',
            filter: ['<', ['get', 'fit'], 0],
            paint: { 'fill-pattern': 'hatch' },
          })
          m.addLayer({
            id: 'cells-line',
            type: 'line',
            source: 'cells',
            // hairline in --rule: keeps the lowest step visible on the wash (1.01 : 1 without it)
            paint: { 'line-color': '#d4d4d2', 'line-width': 0.5 },
          })
          m.addLayer({
            id: 'cells-outline',
            type: 'line',
            source: 'cells',
            filter: ['==', ['get', 'outline'], 1],
            paint: { 'line-color': '#111111', 'line-width': 2.4 },
          })
          // university outlines above the cells: grey for all, ink for the programme's sites
          m.addLayer({
            id: 'university-line',
            type: 'line',
            source: 'university',
            paint: { 'line-color': '#8f8f8b', 'line-width': 1 },
          })
          m.addLayer({
            id: 'university-line-active',
            type: 'line',
            source: 'university',
            filter: ['in', ['get', 'site'], ['literal', []]],
            paint: { 'line-color': '#111111', 'line-width': 2.4 },
          })
          // live routes of the selected listing (F4.5), above the cells and outlines
          m.addSource('routes', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
          })
          m.addLayer({
            id: 'routes-casing',
            type: 'line',
            source: 'routes',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#ffffff', 'line-width': 5, 'line-opacity': 0.9 },
          })
          m.addLayer({
            id: 'routes-line',
            type: 'line',
            source: 'routes',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#111111', 'line-width': 2.4 },
          })
          setReady(true)
          onReady?.()
        })
        m.on('click', (e: MapMouseEvent) => {
          // a university building shows its card (N35) instead of the cell under it
          const b = m.queryRenderedFeatures(e.point, { layers: ['university-fill'] })[0]
          if (b) {
            buildingRef.current(b.properties ?? {}, [e.lngLat.lng, e.lngLat.lat])
            return
          }
          const f = m.queryRenderedFeatures(e.point, { layers: ['cells-fill'] })[0]
          clickRef.current([e.lngLat.lng, e.lngLat.lat], (f?.properties?.id as string) ?? null)
        })
        for (const layer of ['cells-fill', 'university-fill']) {
          m.on('mousemove', layer, () => (m.getCanvas().style.cursor = 'pointer'))
          m.on('mouseleave', layer, () => (m.getCanvas().style.cursor = ''))
        }
        map.current = m
        // the side columns fold and resize (N30): keep the canvas the size of its box
        resizeObs.current = new ResizeObserver(() => m.resize())
        resizeObs.current.observe(box.current)
      } catch (e) {
        console.error('map failed to load', e)
        onFail?.()
      }
    })()
    return () => {
      cancelled = true
      resizeObs.current?.disconnect()
      map.current?.remove()
      map.current = null
    }
    // created once; bounds and label are read at creation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // cells
  useEffect(() => {
    if (!ready || !map.current) return
    ;(map.current.getSource('cells') as GeoJSONSource).setData(toGeoJson(cells))
  }, [ready, cells])

  // grid visibility (map toggle): the layers exist once the style has loaded
  useEffect(() => {
    if (!ready || !map.current) return
    const visibility = showCells ? 'visible' : 'none'
    for (const id of ['cells-fill', 'cells-nodata', 'cells-line', 'cells-outline']) {
      map.current.setLayoutProperty(id, 'visibility', visibility)
    }
  }, [ready, showCells])

  // routes of the selected listing
  useEffect(() => {
    if (!ready || !map.current) return
    const source = map.current.getSource('routes') as GeoJSONSource | undefined
    source?.setData({
      type: 'FeatureCollection',
      features: routes.map((r) => ({
        type: 'Feature' as const,
        properties: { mode: r.mode },
        geometry: { type: 'LineString' as const, coordinates: r.coordinates },
      })),
    })
  }, [ready, routes])

  // labelled destinations of the selected listing (N29): where each trip goes, how long, and
  // whether the place is open at that time. Hover (or focus) shows an info card; a click pins it
  // until its × is pressed (N30).
  useEffect(() => {
    const lib = ml.current
    if (!ready || !map.current || !lib) return
    poiObjs.current.forEach((m) => m.remove())
    poiObjs.current = pois.map((poi) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = `poi-marker${poi.campus ? ' is-campus' : ''}${poi.open === false ? ' is-closed' : ''}`
      const dot = document.createElement('span')
      dot.className = 'poi-dot'
      const text = document.createElement('span')
      text.className = 'poi-label'
      const name = document.createElement('strong')
      name.textContent = poi.name
      const detail = document.createElement('span')
      detail.textContent = poi.detail
      text.append(name, detail)
      el.append(dot, text)
      el.setAttribute('aria-label', poiText.more.replace('{name}', `${poi.name}, ${poi.detail}`))
      el.addEventListener('mouseenter', () => setPoiHover(poi.key))
      el.addEventListener('mouseleave', () => setPoiHover((k) => (k === poi.key ? null : k)))
      el.addEventListener('focus', () => setPoiHover(poi.key))
      el.addEventListener('blur', () => setPoiHover((k) => (k === poi.key ? null : k)))
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        setPoiPinned((k) => (k === poi.key ? null : poi.key))
      })
      return new lib.Marker({ element: el, anchor: 'left', offset: [-6, 0] }).setLngLat(poi.point).addTo(map.current!)
    })
    // poiText is static per language; the markers are rebuilt with the POIs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pois])

  // the info card of the hovered or pinned destination
  const activePoi = pois.find((p) => p.key === (poiPinned ?? poiHover)) ?? null
  const pinned = !!activePoi && activePoi.key === poiPinned
  useEffect(() => {
    const lib = ml.current
    // forget the old card before removing it, so its close event does not unpin the new one
    const old = poiPopup.current
    poiPopup.current = null
    old?.remove()
    if (!ready || !map.current || !lib || !activePoi) return
    const box = document.createElement('div')
    box.className = 'poi-card'
    // photos of the place (N33, N38): absolute, or paths below our own API; one at a time
    const photos = (activePoi.photos ?? [])
      .filter((p) => /^(https?:\/\/|\/)/.test(p))
      .map((p) => (p.startsWith('/') ? `${API_BASE}${p}` : p))
    if (photos.length) {
      const figure = document.createElement('figure')
      figure.className = 'poi-card-gallery'
      const img = document.createElement('img')
      img.className = 'poi-card-photo'
      img.alt = ''
      img.referrerPolicy = 'no-referrer'
      let shown = 0
      const count = document.createElement('span')
      const show = (i: number) => {
        shown = (i + photos.length) % photos.length
        img.src = photos[shown]
        count.textContent = `${shown + 1} / ${photos.length}`
      }
      img.addEventListener('error', () => {
        if (photos.length === 1) figure.remove()
      })
      figure.append(img)
      if (photos.length > 1) {
        const nav = document.createElement('figcaption')
        nav.className = 'poi-card-gallery-nav'
        const step = (label: string, text: string, by: number) => {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'btn-link'
          b.textContent = text
          b.setAttribute('aria-label', label)
          b.addEventListener('click', (e) => {
            e.stopPropagation()
            show(shown + by)
          })
          return b
        }
        count.className = 'num small'
        nav.append(step(poiText.photoPrev, '‹', -1), count, step(poiText.photoNext, '›', 1))
        figure.append(nav)
      }
      show(0)
      box.append(figure)
    }
    const title = document.createElement('p')
    title.className = 'poi-card-title'
    title.textContent = activePoi.name
    const detail = document.createElement('p')
    detail.className = 'poi-card-detail'
    detail.textContent = activePoi.detail
    box.append(title, detail)
    if (activePoi.businessStatus) {
      const status = document.createElement('p')
      status.className = 'poi-card-status'
      status.textContent = activePoi.businessStatus
      box.append(status)
    }
    if (activePoi.category) {
      const category = document.createElement('p')
      category.className = 'poi-card-category'
      category.textContent = activePoi.category
      box.append(category)
    }
    if (activePoi.address) {
      const address = document.createElement('p')
      address.className = 'poi-card-address'
      address.textContent = activePoi.address
      box.append(address)
    }
    if (activePoi.rating != null && activePoi.ratingLabel) {
      const rating = document.createElement('p')
      rating.className = 'poi-card-rating'
      const stars = document.createElement('span')
      stars.className = 'poi-stars'
      stars.setAttribute('aria-hidden', 'true')
      const full = Math.max(0, Math.min(5, Math.round(activePoi.rating)))
      stars.textContent = '★'.repeat(full) + '☆'.repeat(5 - full)
      const text = document.createElement('span')
      text.textContent = activePoi.ratingLabel
      rating.append(stars, text)
      box.append(rating)
    }
    if (activePoi.open != null) {
      const open = document.createElement('p')
      open.className = `poi-card-open${activePoi.open ? '' : ' is-closed'}`
      open.textContent = activePoi.openLabel ?? ''
      if (activePoi.openLabel) box.append(open)
    }
    if (activePoi.hours?.length) {
      const head = document.createElement('p')
      head.className = 'poi-card-head'
      head.textContent = activePoi.hoursFromSource ? poiText.hoursSource : poiText.hours
      const ul = document.createElement('ul')
      ul.className = 'poi-card-hours'
      for (const line of activePoi.hours) {
        const li = document.createElement('li')
        li.textContent = line
        ul.append(li)
      }
      box.append(head, ul)
    }
    if (activePoi.lines.length) {
      const ul = document.createElement('ul')
      for (const line of activePoi.lines) {
        const li = document.createElement('li')
        li.textContent = line
        ul.append(li)
      }
      box.append(ul)
    }
    if (activePoi.website && /^https?:\/\//.test(activePoi.website)) {
      const a = document.createElement('a')
      a.href = activePoi.website
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = `${poiText.website} ↗`
      box.append(a)
    }
    // photo and rating are the source's: credit and link to the place there
    if ((photos.length || activePoi.rating != null) && activePoi.source && /^https?:\/\//.test(activePoi.source)) {
      const credit = document.createElement('a')
      credit.className = 'poi-card-credit'
      credit.href = activePoi.source
      credit.target = '_blank'
      credit.rel = 'noopener noreferrer'
      credit.textContent = `${poiText.source} ↗`
      box.append(credit)
    }
    // a pinned card lets the student pick another place of the type or avoid this one (N34)
    if (pinned && (activePoi.onAvoid || (activePoi.choices?.length ?? 0) > 1)) {
      const actions = document.createElement('div')
      actions.className = 'poi-card-actions'
      const list = document.createElement('ul')
      list.className = 'poi-card-choices'
      list.hidden = true
      for (const c of activePoi.choices ?? []) {
        const li = document.createElement('li')
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'trip-option'
        b.textContent = c.label
        b.setAttribute('aria-pressed', String(c.current))
        b.addEventListener('click', () => activePoi.onChoose?.(c.id))
        li.append(b)
        list.append(li)
      }
      if ((activePoi.choices?.length ?? 0) > 1) {
        const more = document.createElement('button')
        more.type = 'button'
        more.className = 'btn-link small'
        more.textContent = poiText.choose
        more.setAttribute('aria-expanded', 'false')
        more.addEventListener('click', () => {
          list.hidden = !list.hidden
          more.setAttribute('aria-expanded', String(!list.hidden))
        })
        actions.append(more)
      }
      if (activePoi.onAvoid) {
        const avoid = document.createElement('button')
        avoid.type = 'button'
        avoid.className = 'btn-link small'
        avoid.textContent = poiText.avoid
        avoid.addEventListener('click', () => activePoi.onAvoid?.())
        actions.append(avoid)
      }
      box.append(actions, list)
    }
    const popup = new lib.Popup({
      closeButton: pinned,
      closeOnClick: false,
      closeOnMove: false,
      // no fixed anchor: with a photo the card is tall, so MapLibre opens it where it fits (N33)
      offset: 14,
      maxWidth: '280px',
      className: pinned ? 'poi-popup is-pinned' : 'poi-popup',
    })
      .setLngLat(activePoi.point)
      .setDOMContent(box)
      .addTo(map.current)
    const btn = popup.getElement()?.querySelector('.maplibregl-popup-close-button')
    btn?.setAttribute('aria-label', poiText.close)
    btn?.setAttribute('title', poiText.close)
    popup.on('close', () => {
      if (poiPopup.current === popup) setPoiPinned(null)
    })
    poiPopup.current = popup
    // poiText is static per language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, activePoi, pinned])


  // highlight the programme's teaching buildings (N31/N35)
  useEffect(() => {
    if (!ready || !map.current) return
    const ids = Object.keys(universityShares)
    // ids are teaching buildings; data from before N31 names whole campus areas instead
    const filter = [
      'any',
      ['in', ['coalesce', ['get', 'building_id'], ''], ['literal', ids]],
      ['in', ['coalesce', ['get', 'area'], ''], ['literal', ids]],
    ] as never
    map.current.setFilter('university-line-active', filter)
    map.current.setFilter('university-fill-active', filter)
  }, [ready, universityShares])

  // the card of a clicked university building (N35): name, address, the student's share of
  // campus time there, the institutes of the official address list
  const buildingPopup = useRef<Popup | null>(null)
  const showBuildingCard = useCallback(
    (props: Record<string, unknown>, point: LonLat) => {
      const lib = ml.current
      if (!lib || !map.current) return
      buildingPopup.current?.remove()
      const str = (k: string) => (typeof props[k] === 'string' && props[k] ? (props[k] as string) : null)
      // MapLibre hands array properties back as JSON text
      let institutes: string[] = []
      try {
        const raw = props.institutes
        const list: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (Array.isArray(list)) institutes = list.filter((x): x is string => typeof x === 'string')
      } catch {
        institutes = []
      }
      const id = str('building_id')
      const box = document.createElement('div')
      box.className = 'poi-card building-card'
      box.dataset.testid = 'building-card'
      const title = document.createElement('p')
      title.className = 'poi-card-title'
      title.textContent = str('title') ?? str('name') ?? 'Universität Tübingen'
      box.append(title)
      const address = str('address')
      if (address && !title.textContent.startsWith(address)) {
        const p = document.createElement('p')
        p.className = 'poi-card-detail'
        p.textContent = address
        box.append(p)
      }
      const pct = (x: number) => Math.max(1, Math.round(x * 100))
      const share = id ? universityShares[id] : undefined
      const area = str('area')
      const areaShare = area ? universityShares[area] : undefined
      const line =
        share != null
          ? buildingText.share(pct(share))
          : areaShare != null
            ? buildingText.shareArea(pct(areaShare))
            : id
              ? buildingText.teaching
              : null
      if (line) {
        const p = document.createElement('p')
        p.className = share != null || areaShare != null ? 'poi-card-open' : 'poi-card-open is-closed'
        p.textContent = line
        box.append(p)
      }
      if (institutes.length) {
        const head = document.createElement('p')
        head.className = 'poi-card-head'
        head.textContent = buildingText.institutes
        const ul = document.createElement('ul')
        for (const line of institutes) {
          const li = document.createElement('li')
          li.textContent = line
          ul.append(li)
        }
        box.append(head, ul)
      }
      const popup = new lib.Popup({ offset: 6, maxWidth: '280px', className: 'poi-popup is-pinned' })
        .setLngLat(point)
        .setDOMContent(box)
        .addTo(map.current)
      const btn = popup.getElement()?.querySelector('.maplibregl-popup-close-button')
      btn?.setAttribute('aria-label', buildingText.close)
      btn?.setAttribute('title', buildingText.close)
      buildingPopup.current = popup
    },
    [universityShares, buildingText],
  )
  useEffect(() => {
    buildingRef.current = showBuildingCard
  }, [showBuildingCard])

  // hover card of a WG marker (N34), one at a time
  const listingPopup = useRef<Popup | null>(null)
  const listingHover = useRef<string | null>(null)
  const hideListingCard = useCallback(() => {
    listingPopup.current?.remove()
    listingPopup.current = null
    listingHover.current = null
  }, [])
  const showListingCard = useCallback((key: string, point: LonLat, card: NonNullable<MapMarker['card']>) => {
    const lib = ml.current
    if (!lib || !map.current) return
    hideListingCard()
    listingHover.current = key
    const box = document.createElement('div')
    box.className = 'poi-card listing-card-map'
    if (card.photo && /^https?:\/\//.test(card.photo)) {
      const img = document.createElement('img')
      img.className = 'poi-card-photo'
      img.src = card.photo
      img.alt = ''
      img.referrerPolicy = 'no-referrer'
      img.addEventListener('error', () => img.remove())
      box.append(img)
    }
    const title = document.createElement('p')
    title.className = 'poi-card-title'
    title.textContent = card.title
    box.append(title)
    for (const line of card.lines) {
      const p = document.createElement('p')
      p.className = 'poi-card-detail'
      p.textContent = line
      box.append(p)
    }
    const hint = document.createElement('p')
    hint.className = 'poi-card-credit'
    hint.textContent = card.hint
    box.append(hint)
    listingPopup.current = new lib.Popup({
      closeButton: false,
      closeOnClick: false,
      closeOnMove: false,
      offset: 16,
      maxWidth: '260px',
      className: 'poi-popup listing-popup',
    })
      .setLngLat(point)
      .setDOMContent(box)
      .addTo(map.current)
  }, [hideListingCard])

  // markers
  useEffect(() => {
    const lib = ml.current
    if (!ready || !map.current || !lib) return
    markerObjs.current.forEach((m) => m.remove())
    // routes and labels arriving rebuild the markers: keep the WG card unless its WG is gone
    if (listingHover.current && !markers.some((mk) => mk.key === listingHover.current)) hideListingCard()
    markerObjs.current = markers.map((mk) => {
      if (mk.kind === 'listing') {
        // a current WG-Gesucht ad: square marker, click opens the detail in Find
        const el = document.createElement('button')
        el.type = 'button'
        el.className = `listing-marker${mk.selected ? ' is-selected' : ''}`
        el.title = mk.title
        if (mk.selected) el.setAttribute('aria-pressed', 'true')
        el.setAttribute('aria-label', mk.title)
        el.textContent = mk.text
        el.addEventListener('click', (ev) => {
          ev.stopPropagation()
          hideListingCard()
          mk.onClick?.()
        })
        if (mk.card) {
          const card = mk.card
          const show = () => showListingCard(mk.key, mk.point, card)
          el.addEventListener('mouseenter', show)
          el.addEventListener('focus', show)
          el.addEventListener('mouseleave', hideListingCard)
          el.addEventListener('blur', hideListingCard)
        }
        return new lib.Marker({ element: el, anchor: 'center' }).setLngLat(mk.point).addTo(map.current!)
      }
      if (mk.kind === 'poi') {
        const el = document.createElement('span')
        el.className = 'poi'
        el.title = mk.title
        el.setAttribute('aria-hidden', 'true')
        el.innerHTML = '<span class="poi-dot"></span><span class="poi-text"></span>'
        ;(el.lastChild as HTMLElement).textContent = mk.text
        return new lib.Marker({ element: el, anchor: 'left', offset: [-4, 0] }).setLngLat(mk.point).addTo(map.current!)
      }
      if (mk.kind === 'label') {
        // orientation only (no basemap yet); hidden from screen readers, the cards name the areas
        const el = document.createElement('span')
        el.className = 'area-label'
        el.setAttribute('aria-hidden', 'true')
        el.textContent = mk.text
        return new lib.Marker({ element: el, anchor: 'top', offset: [0, 14] }).setLngLat(mk.point).addTo(map.current!)
      }
      const el = document.createElement('button')
      el.type = 'button'
      // MapLibre positions the element with its own transform, so the shape is an inner element
      el.className = mk.kind === 'pin' ? 'pin-wrap' : 'rank-marker'
      el.title = mk.title
      el.setAttribute('aria-label', mk.title)
      const text = mk.text.replace(/[<>&]/g, '')
      el.innerHTML = mk.kind === 'pin' ? `<span class="pin"><span>${text}</span></span>` : `<span>${text}</span>`
      if (mk.onClick) {
        el.addEventListener('click', (ev) => {
          ev.stopPropagation()
          mk.onClick?.()
        })
      }
      return new lib.Marker({ element: el, anchor: mk.kind === 'pin' ? 'bottom' : 'center' })
        .setLngLat(mk.point)
        .addTo(map.current!)
    })
  }, [ready, markers, showListingCard, hideListingCard])

  // popup (React content through a portal)
  useEffect(() => {
    const lib = ml.current
    if (!ready || !map.current || !lib) return
    popupObj.current?.remove()
    popupObj.current = null
    if (!popup) return
    const p = new lib.Popup({ closeButton: true, maxWidth: '260px', offset: 8 })
      .setLngLat(popup.point)
      .setDOMContent(popupEl)
      .addTo(map.current)
    p.on('close', () => {
      if (popupObj.current === p) closeRef.current?.()
    })
    popupObj.current = p
  }, [ready, popup?.point, popupEl]) // eslint-disable-line react-hooks/exhaustive-deps

  // fly to a focus point (Find → Check, Check → nearby)
  useEffect(() => {
    if (!ready || !map.current || !focus) return
    map.current.flyTo({ center: focus, zoom: Math.max(map.current.getZoom(), 14.5), essential: true })
  }, [ready, focus])

  return (
    <>
      <div ref={box} className="map" />
      {popup && createPortal(popup.content, popupEl)}
    </>
  )
}
