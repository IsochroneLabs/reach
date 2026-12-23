import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { GeoJSONSource, Map as MlMap, MapMouseEvent, Marker, Popup, PositionAnchor } from 'maplibre-gl'
// MapLibre 6 looks for its worker next to its own module; the bundle moves it, so pass the URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

import type { LonLat } from '../api/types'
import type { Poi, RouteLine } from '../remote/listings'
import { API_BASE, BASEMAP_STYLE, USE_FIXTURES } from '../config'
import { cellCentre, cellRing } from '../geo/laea'
import { loadBuildings, loadLabels, loadMeta, loadTrees, type FC } from '../map/data'
import {
  addHousesAndTrees,
  addLandLabels,
  addWashLayer,
  applyView,
  provideImages,
  setHouseView,
  trackZoomClasses,
  updateWash,
  type MapViewMode,
} from '../map/illustrated'

/** In 2D the house footprints load from this zoom on (they show from 13.5, illustrated.ts). */
const FOOTPRINT_ZOOM = 13.5
import { glyphSvg, glyphTypes, pinImage } from '../map/icons'
import { reducedMotion, tokenMs } from '../ui/motion'
import {
  addLglDem,
  hideHousesIn,
  LGL_LAYER,
  LGL_TERRAIN,
  LglBuildingsLayer,
  loadLgl3dManifest,
  markHousesIn,
  setLglBase,
  setLglRelief,
  setLglSlope,
  setReliefSun,
  type LglBase,
  type LglBuilding,
  type Lgl3dManifest,
} from '../map/lgl3d'
import type { SunPosition } from '../map/sun'
import { illustratedStyle, type IllustratedMeta } from '../map/style'
import { applyCameraLimits, CameraControl, MAX_PITCH_3D, MAX_ZOOM, type CameraText } from '../map/camera'
import { MAP_3D_BEARING, MAP_3D_PITCH } from '../settings'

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
  kind: 'rank' | 'pin' | 'label' | 'listing'
  title: string
  /** the open WG: drawn inverted */
  selected?: boolean
  /** hover card of a WG marker (N34): photo, title, facts, and what a click does */
  card?: { photo?: string; title: string; lines: string[]; hint: string }
  onClick?: () => void
}

const HATCH_INK = '#666666'
/** place pins appear from about the zoom of a district (N42) */
// the POI card: width (px)
/** The pin's symbol sits this far (px) from the card's corner, centre of the symbol: inset 8 + half of 28. */
const LOGO_CENTRE = 22
const POPUP_WIDTH = 280
/** The map zooms at least this close to a pinned place before its card unfolds. */
const POI_ZOOM = 16

/** Folds a card back into its pin, then removes it (at once under reduced motion). */
function retirePopup(p: Popup | null): void {
  if (!p) return
  const el = p.getElement()
  if (!el || reducedMotion()) {
    p.remove()
    return
  }
  el.classList.add('is-leaving')
  setTimeout(() => p.remove(), tokenMs('--motion-pop', 260))
}
const PLACES_MIN_ZOOM = 13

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
 * MapLibre map (lazy-loaded) on the illustrated basemap (design.md §6.1): the fit as a watercolour
 * wash with the 100 m cells invisible on top for clicks, 3D or flat, houses and trees in 3D,
 * markers for ranks and places, and a popup whose content is rendered by React. Knows nothing
 * about Find or Check.
 */
export function MapView({
  bounds,
  cells,
  showCells,
  view,
  base = 'map',
  houses: showHouses = true,
  trees: showTrees = false,
  slope = false,
  sun = null,
  highlight = null,
  onLgl,
  markers,
  routes,
  pois,
  places,
  poiText,
  universityShares,
  buildingText,
  lglText,
  cameraText,
  focus,
  label,
  popup,
  onMapClick,
  onReady,
  onFail,
}: {
  bounds: [LonLat, LonLat] | null
  cells: DrawCell[]
  /** false = hide the fit wash and its legend (the map toggle) */
  showCells: boolean
  /** illustrated map: 3D (terrain, oblique camera) or flat (design.md §6.1) */
  view: MapViewMode
  /** with LGL data (notes N46, local only): the drawn map with the DOM1 relief, the aerial image
   * or the DTK10 topographic map */
  base?: LglBase
  /** houses on the map: the drawn ones, with LGL data the LoD2 buildings in 3D */
  houses?: boolean
  /** with LGL data, 3D view: single trees from the nDOM (N47) */
  trees?: boolean
  /** with LGL data: streets coloured by their gradient (N47) */
  slope?: boolean
  /** with LGL data: light and shadows from this sun position, null = the drawn map's light (N47) */
  sun?: SunPosition | null
  /** with LGL data, 3D view: the house at this point (the open WG) is marked and its card shown */
  highlight?: LonLat | null
  /** the LGL data loaded (their manifest): the LGL controls can show */
  onLgl?: () => void
  markers: MapMarker[]
  /** live walk/bike routes of the selected listing (F4.5) */
  routes: RouteLine[]
  /** destinations of the selected listing's trips, labelled (N29) */
  pois: Poi[]
  /** every place of the student's types and categories: symbol pins from the district zoom (N42) */
  places: Poi[]
  /** words of the POI info card in the current language */
  poiText: {
    close: string
    website: string
    more: string
    hours: string
    hoursSource: string
    source: string
    ratingCounts: string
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
  /** words of the LoD2 building card (LGL data) */
  lglText?: {
    close: string
    building: string
    height: (m: string) => string
    ridge: (m: string) => string
    eave: (m: string) => string
    ground: (m: string) => string
    roof: string
    source: string
    wgHouse: string
    storeys: (n: number) => string
  }
  /** words of the turn and tilt buttons (3D) */
  cameraText: CameraText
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
  const pendingOpen = useRef<(() => void) | null>(null)
  const lastPoi = useRef<string | null>(null)
  const lastPinned = useRef(false)
  const [poiHover, setPoiHover] = useState<string | null>(null)
  const [poiPinned, setPoiPinned] = useState<string | null>(null)
  const popupObj = useRef<Popup | null>(null)
  const [popupEl] = useState(() => document.createElement('div'))
  const [ready, setReady] = useState(false)
  const meta = useRef<IllustratedMeta | null>(null)
  const viewRef = useRef(view)
  const housesRequested = useRef(false)
  const housesData = useRef<FC | null>(null)
  const trees = useRef<FC | null>(null)
  const houses = showHouses
  const [lglReady, setLglReady] = useState(false)
  const [housesLoaded, setHousesLoaded] = useState(false)
  const lgl = useRef<{
    manifest: Lgl3dManifest
    layer: LglBuildingsLayer | null
    raycaster: InstanceType<typeof import('three')['Raycaster']> | null
  } | null>(null)
  const lglCardRef = useRef<(b: LglBuilding, point: LonLat, wg?: boolean) => void>(() => {})
  const cameraCtl = useRef<CameraControl | null>(null)
  const onLglRef = useRef(onLgl)
  useEffect(() => {
    onLglRef.current = onLgl
  }, [onLgl])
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
        const [lib, illustrated] = await Promise.all([
          import('maplibre-gl'),
          // the illustrated basemap (D5: our own origin); a custom BASEMAP_STYLE replaces it
          BASEMAP_STYLE ? Promise.resolve(null) : loadMeta(),
          import('maplibre-gl/dist/maplibre-gl.css'),
        ])
        if (cancelled || !box.current) return
        ml.current = lib
        meta.current = illustrated
        lib.setWorkerUrl(workerUrl)
        const m = new lib.Map({
          container: box.current,
          style: illustrated ? illustratedStyle(illustrated) : BASEMAP_STYLE,
          bounds: bounds ?? undefined,
          // phones: keep the cells above the bottom sheet (peek ≈ 32 % of the height)
          fitBoundsOptions: {
            padding: window.innerWidth < 768 ? { top: 56, left: 12, right: 12, bottom: Math.round(window.innerHeight * 0.34) } : 24,
          },
          attributionControl: false,
          maxPitch: MAX_PITCH_3D,
          // the overview layer covers this much; beyond it the map would be bare
          maxBounds: illustrated?.overview_bbox,
          maxZoom: MAX_ZOOM,
          minZoom: 11,
          canvasContextAttributes: { antialias: true },
        })
        provideImages(m)
        trackZoomClasses(m)
        // the compass turns the 3D view back to its bearing
        m.addControl(new lib.NavigationControl({ visualizePitch: true }), 'top-right')
        // turn and tilt buttons for the 3D view
        const camera = new CameraControl(cameraText, { pitch: MAP_3D_PITCH, bearing: MAP_3D_BEARING })
        m.addControl(camera, 'top-right')
        camera.show(viewRef.current === '3d')
        cameraCtl.current = camera
        m.getCanvas().setAttribute('aria-label', label)
        m.on('load', () => {
          // university buildings of the OSM extract, below the cells; the outlines go above
          m.addSource('university', { type: 'geojson', data: '/basemap/university.geojson' })
          m.addLayer({
            id: 'university-fill',
            type: 'fill',
            source: 'university',
            paint: { 'fill-color': '#B4523A', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.02, 13.5, 0.07] },
          })
          m.addLayer({
            id: 'university-fill-active',
            type: 'fill',
            source: 'university',
            filter: ['in', ['get', 'site'], ['literal', []]],
            paint: { 'fill-color': '#B4523A', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0.06, 13.5, 0.2] },
          })
          // the fit as a watercolour wash below the relief shading (design.md §6.1)
          if (illustrated) addWashLayer(lib, m, illustrated.bbox, m.getLayer('hillshade') ? 'hillshade' : undefined)
          m.addSource('cells', { type: 'geojson', data: toGeoJson([]) })
          m.addImage('hatch', hatchImage())
          m.addLayer({
            id: 'cells-fill',
            type: 'fill',
            source: 'cells',
            // invisible: the wash shows the fit; the squares stay for clicks and the pointer
            paint: { 'fill-color': '#000000', 'fill-opacity': 0 },
          })
          m.addLayer({
            id: 'cells-nodata',
            type: 'fill',
            source: 'cells',
            filter: ['<', ['get', 'fit'], 0],
            paint: { 'fill-pattern': 'hatch' },
          })
          m.addLayer({
            id: 'cells-outline',
            type: 'line',
            source: 'cells',
            filter: ['==', ['get', 'outline'], 1],
            // better places nearby: a dashed petrol outline like the top areas of the mockup
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#26476B', 'line-width': 2, 'line-dasharray': [2, 1.6] },
          })
          // university outlines above the cells: grey for all, ink for the programme's sites
          m.addLayer({
            id: 'university-line',
            type: 'line',
            source: 'university',
            paint: { 'line-color': '#B4523A', 'line-width': 0.8, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 13, 0.45] },
          })
          m.addLayer({
            id: 'university-line-active',
            type: 'line',
            source: 'university',
            filter: ['in', ['get', 'site'], ['literal', []]],
            paint: { 'line-color': '#9A4430', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 2.2] },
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
            paint: {
              'line-color': '#FBF8F1',
              'line-width': ['interpolate', ['linear'], ['zoom'], 12, 5, 16, 9, 18, 13],
              'line-opacity': 0.95,
            },
          })
          m.addLayer({
            id: 'routes-line',
            type: 'line',
            source: 'routes',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            // solid lines along the streets (Rico, 9 Dec 2026: no dashes): walk petrol, bike
            // terracotta (design.md §6.2), wider when zoomed in
            paint: {
              'line-color': ['match', ['get', 'mode'], 'bike', '#B4523A', '#26476B'],
              'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2.4, 16, 4.5, 18, 7],
              'line-opacity': 0.9,
            },
          })
          if (illustrated) {
            loadLabels()
              .then((labels) => {
                if (!cancelled) addLandLabels(lib, m, labels)
              })
              .catch((e) => console.warn('names of hills and rivers not loaded', e))
          }
          // every place of the student's types: round petrol pins with the type's symbol, from the
          // district zoom on, above the routes (N42); overlapping pins give way to each other
          for (const type of glyphTypes()) {
            const { data, pixelRatio } = pinImage(type)
            if (!m.hasImage(`place-${type}`)) m.addImage(`place-${type}`, data, { pixelRatio })
          }
          m.addSource('places', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
          m.addLayer({
            id: 'places',
            type: 'symbol',
            source: 'places',
            minzoom: PLACES_MIN_ZOOM,
            layout: {
              'icon-image': ['concat', 'place-', ['get', 'icon']],
              'icon-size': ['interpolate', ['linear'], ['zoom'], PLACES_MIN_ZOOM, 0.8, 15.5, 1],
              'icon-padding': 1,
            },
          })
          m.on('mousemove', 'places', (e) => {
            m.getCanvas().style.cursor = 'pointer'
            const key = e.features?.[0]?.properties?.key as string | undefined
            if (key) setPoiHover(key)
          })
          m.on('mouseleave', 'places', () => {
            m.getCanvas().style.cursor = ''
            setPoiHover((k) => (k?.startsWith('place|') ? null : k))
          })
          // sample data and dev server only: lets the browser tests find the pins on the canvas
          if (USE_FIXTURES || import.meta.env.DEV) (window as unknown as { __reachMap?: MlMap }).__reachMap = m
          applyView(m, viewRef.current, false)
          setReady(true)
          onReady?.()
        })
        m.on('click', (e: MapMouseEvent) => {
          // a place pin pins its card (N42)
          const place = m.getLayer('places') ? m.queryRenderedFeatures(e.point, { layers: ['places'] })[0] : undefined
          const placeKey = place?.properties?.key as string | undefined
          if (placeKey) {
            setPoiPinned((k) => (k === placeKey ? null : placeKey))
            return
          }
          // LGL data: a LoD2 building shows its function and heights (N46)
          const lg = lgl.current
          if (lg?.layer && lg.raycaster && m.getLayoutProperty(LGL_LAYER, 'visibility') !== 'none') {
            const hit = lg.layer.pick(e.point, lg.raycaster)
            if (hit) {
              lglCardRef.current(hit, [e.lngLat.lng, e.lngLat.lat])
              return
            }
          }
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

  // cells: the invisible squares (clicks) and the wash painted from their centres
  useEffect(() => {
    if (!ready || !map.current) return
    ;(map.current.getSource('cells') as GeoJSONSource).setData(toGeoJson(cells))
    if (meta.current) {
      const wash = cells.flatMap((c) => {
        const p = c.fit == null ? null : cellCentre(c.id)
        return p ? [{ lon: p[0], lat: p[1], fit: c.fit! }] : []
      })
      updateWash(map.current, wash, meta.current.bbox)
    }
  }, [ready, cells])

  // wash visibility (map toggle): the layers exist once the style has loaded
  useEffect(() => {
    if (!ready || !map.current) return
    const visibility = showCells ? 'visible' : 'none'
    for (const id of ['fitwash', 'cells-fill', 'cells-nodata', 'cells-outline']) {
      if (map.current.getLayer(id)) map.current.setLayoutProperty(id, 'visibility', visibility)
    }
    // a hidden layer gets no mouseleave: the hand of a cell under the pointer would stay
    if (!showCells) map.current.getCanvas().style.cursor = ''
  }, [ready, showCells])

  // 3D or flat (map toggle)
  useEffect(() => {
    viewRef.current = view
    // the turn and tilt buttons follow the chosen view at once, also while the map still loads
    cameraCtl.current?.show(view === '3d')
    if (!ready || !map.current) return
    const m = map.current
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // 3D: open the limits before tilting; 2D: close them once the camera lies flat
    if (view === '3d') applyCameraLimits(m, view)
    applyView(m, view, !still, lgl.current ? LGL_TERRAIN : undefined)
    if (view !== '3d') {
      if (m.isMoving()) m.once('moveend', () => viewRef.current === view && applyCameraLimits(m, view))
      else applyCameraLimits(m, view)
    }
    // houses and trees (≈ 9 MB, ≈ 0.7 s of map work): on the first switch to 3D, or in 2D once
    // the map is zoomed in far enough for the house footprints (the flat view stays light
    // for weak devices while zoomed out)
    const load = () => {
      if (!meta.current || housesRequested.current) return
      housesRequested.current = true
      Promise.all([loadBuildings(), loadTrees()])
        .then(([b, t]) => {
          if (map.current !== m) return
          housesData.current = b
          trees.current = t
          if (lgl.current) {
            markHousesIn(b, lgl.current.manifest.area.lnglat)
            markHousesIn(t, lgl.current.manifest.area.lnglat)
          }
          addHousesAndTrees(m, b, t)
          setHousesLoaded(true)
        })
        .catch((e) => console.warn('houses and trees not loaded', e))
    }
    if (view === '3d') load()
    else {
      const near = () => m.getZoom() >= FOOTPRINT_ZOOM && load()
      near()
      m.on('zoomend', near)
      return () => {
        m.off('zoomend', near)
      }
    }
  }, [ready, view])

  // LGL data (N46, N48): the manifest at once, so the LGL controls can show while the map still
  // loads (slow devices); the true terrain once the map is ready. A build-time constant
  // (vite.config.ts): without LGL3D_DIR or VITE_LGL3D these effects and three.js drop out.
  const lglManifest = useRef<Promise<Lgl3dManifest | null> | null>(null)
  useEffect(() => {
    if (!__LGL3D__) return
    const p = loadLgl3dManifest()
    lglManifest.current = p
    p.then((manifest) => manifest && onLglRef.current?.())
  }, [])
  useEffect(() => {
    if (!__LGL3D__ || !ready || !map.current || !ml.current || lgl.current) return
    const m = map.current
    const lib = ml.current
    let stop = false
    ;(lglManifest.current ?? loadLgl3dManifest()).then((manifest) => {
      if (stop || map.current !== m) return
      if (!manifest) {
        console.warn('LGL data: no /lgl3d/manifest.json (start the dev server with LGL3D_DIR)')
        return
      }
      addLglDem(lib, m, manifest)
      lgl.current = { manifest, layer: null, raycaster: null }
      // houses and trees already on the map: mark the ones the LGL data replace
      if (housesData.current && trees.current) {
        markHousesIn(housesData.current, manifest.area.lnglat)
        markHousesIn(trees.current, manifest.area.lnglat)
        ;(m.getSource('buildings') as GeoJSONSource | undefined)?.setData(housesData.current as never)
        ;(m.getSource('trees') as GeoJSONSource | undefined)?.setData(trees.current as never)
      }
      if (viewRef.current === '3d') m.setTerrain(LGL_TERRAIN)
      setLglReady(true)
    })
    return () => {
      stop = true
    }
  }, [ready])

  // basemap (map, satellite or topo), houses and trees on or off
  const [lglLayerReady, setLglLayerReady] = useState(false)
  useEffect(() => {
    if (!ready || !map.current) return
    const m = map.current
    setHouseView(m, view, houses)
    const lg = lgl.current
    if (!__LGL3D__ || !lg) return
    // inside the LGL area the drawn houses and trees step aside for LoD2, relief, photo or DTK10
    hideHousesIn(m, true)
    setLglBase(m, lg.manifest, base)
    // the surface relief (every house and tree a bump) only in 3D; 2D stays the plain map
    setLglRelief(m, lg.manifest, base === 'map' && view === '3d')
    const style = base === 'satellite' ? 'satellite' : 'map'
    const trees = showTrees && !!lg.manifest.trees
    const want = (houses || trees) && view === '3d'
    if (want && !lg.layer && ml.current) {
      const lib = ml.current
      import('three').then((three) => {
        if (map.current !== m || lg.layer) return
        const layer = new LglBuildingsLayer(lib, three, lg.manifest)
        m.addLayer(layer)
        lg.layer = layer
        lg.raycaster = new three.Raycaster()
        setLglLayerReady(true)
      })
    }
    if (lg.layer) {
      m.setLayoutProperty(LGL_LAYER, 'visibility', want ? 'visible' : 'none')
      lg.layer.setStyle(style)
      lg.layer.setHouses(houses)
      lg.layer.setTrees(trees)
    }
  }, [ready, lglReady, lglLayerReady, housesLoaded, base, houses, showTrees, view])

  // streets coloured by their gradient
  useEffect(() => {
    const lg = lgl.current
    if (!__LGL3D__ || !ready || !map.current || !lg) return
    setLglSlope(map.current, lg.manifest, slope)
  }, [ready, lglReady, slope])

  // sun and shadows: relief and 3D layer lit from the chosen sun position
  useEffect(() => {
    const lg = lgl.current
    if (!__LGL3D__ || !ready || !map.current || !lg) return
    setReliefSun(map.current, sun)
    lg.layer?.setSun(sun)
  }, [ready, lglReady, lglLayerReady, base, sun])

  // the open WG's house: marked in 3D, its card with height and estimated storeys
  useEffect(() => {
    const lg = lgl.current
    if (!__LGL3D__ || !lg?.layer) return
    const at = highlight
    lg.layer.setHighlight(at, (b) => {
      if (b && at) lglCardRef.current(b, at, true)
    })
  }, [lglLayerReady, highlight])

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
      // the type's symbol in the pin (N42); campus sites the mortarboard
      const dot = document.createElement('span')
      dot.className = 'poi-dot poi-icon'
      dot.append(glyphSvg(poi.campus ? 'campus_site' : (poi.icon ?? '')))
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
      // the 24 px symbol pin sits on the place, the label to its right
      return new lib.Marker({ element: el, anchor: 'left', offset: [-12, 0] }).setLngLat(poi.point).addTo(map.current!)
    })
    // poiText is static per language; the markers are rebuilt with the POIs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pois])

  // the place pins: every place of the student's types that is not already a labelled trip
  useEffect(() => {
    if (!ready || !map.current) return
    const known = new Set(glyphTypes())
    const taken = new Set(pois.map((p) => p.destinationId))
    ;(map.current.getSource('places') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: places
        .filter((p) => !taken.has(p.destinationId))
        .map((p) => ({
          type: 'Feature' as const,
          properties: { key: p.key, name: p.name, icon: p.icon && known.has(p.icon) ? p.icon : 'other' },
          geometry: { type: 'Point' as const, coordinates: p.point },
        })),
    })
  }, [ready, places, pois])

  // the info card of the hovered or pinned destination
  const activeKey = poiPinned ?? poiHover
  const activePoi = pois.find((p) => p.key === activeKey) ?? places.find((p) => p.key === activeKey) ?? null
  const pinned = !!activePoi && activePoi.key === poiPinned
  useEffect(() => {
    const lib = ml.current
    // forget the old card before removing it, so its close event does not unpin the new one
    const old = poiPopup.current
    poiPopup.current = null
    if (pendingOpen.current) map.current?.off('moveend', pendingOpen.current)
    pendingOpen.current = null
    // a pinned card folds the old one back into its pin, lets the map move, and unfolds out of the
    // pin. A rebuild of the card that is already there (new data for the same place) changes
    // nothing on screen; only hover -> pinned animates
    const samePlace = !!activePoi && lastPoi.current === activePoi.key
    const becomesPinned = pinned && !lastPinned.current
    const instant = samePlace && !becomesPinned
    lastPinned.current = pinned
    lastPoi.current = activePoi?.key ?? null
    if (instant) old?.remove()
    else retirePopup(old)
    if (!ready || !map.current || !lib || !activePoi) return
    const box = document.createElement('div')
    box.className = 'poi-card'
    // photos of the place (N33, N40): absolute, or paths below our own API; one at a time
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
        // a photo that does not load leaves the gallery; without any left, no empty frame
        photos.splice(shown, 1)
        if (!photos.length) return figure.remove()
        figure.querySelector('figcaption')?.toggleAttribute('hidden', photos.length === 1)
        show(shown)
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
    const body = document.createElement('div')
    body.className = 'poi-card-body'
    box.append(body)
    // the pin's symbol sits in the card's top left corner, exactly where the pin is: the card
    // grows out of it and folds back into it
    const logo = document.createElement('span')
    logo.className = 'poi-card-logo'
    logo.setAttribute('aria-hidden', 'true')
    logo.append(glyphSvg(activePoi.campus ? 'campus_site' : (activePoi.icon ?? '')))
    box.prepend(logo)
    const title = document.createElement('p')
    title.className = 'poi-card-title'
    title.textContent = activePoi.name
    const detail = document.createElement('p')
    detail.className = 'poi-card-detail'
    detail.textContent = activePoi.detail
    body.append(title, detail)
    if (activePoi.businessStatus) {
      const status = document.createElement('p')
      status.className = 'poi-card-status'
      status.textContent = activePoi.businessStatus
      body.append(status)
    }
    if (activePoi.category) {
      const category = document.createElement('p')
      category.className = 'poi-card-category'
      category.textContent = activePoi.category
      body.append(category)
    }
    if (activePoi.address) {
      const address = document.createElement('p')
      address.className = 'poi-card-address'
      address.textContent = activePoi.address
      body.append(address)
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
      body.append(rating)
    }
    if (activePoi.ratingCounts) {
      // reviews per star, 5 first (N52); the bars are shares of all reviews
      const total = activePoi.ratingCounts.reduce((a, b) => a + b, 0) || 1
      const ul = document.createElement('ul')
      ul.className = 'poi-card-stars'
      ul.setAttribute('aria-label', poiText.ratingCounts)
      for (let star = 5; star >= 1; star--) {
        const count = activePoi.ratingCounts[star - 1]
        const li = document.createElement('li')
        const name = document.createElement('span')
        name.textContent = `${star} ★`
        const bar = document.createElement('i')
        bar.setAttribute('aria-hidden', 'true')
        bar.style.setProperty('--share', String(count / total))
        const n = document.createElement('span')
        n.className = 'num'
        n.textContent = String(count)
        li.append(name, bar, n)
        ul.append(li)
      }
      body.append(ul)
    }
    if (activePoi.open != null) {
      const open = document.createElement('p')
      open.className = `poi-card-open${activePoi.open ? '' : ' is-closed'}`
      open.textContent = activePoi.openLabel ?? ''
      if (activePoi.openLabel) body.append(open)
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
      body.append(head, ul)
    }
    if (activePoi.lines.length) {
      const ul = document.createElement('ul')
      for (const line of activePoi.lines) {
        const li = document.createElement('li')
        li.textContent = line
        ul.append(li)
      }
      body.append(ul)
    }
    if (activePoi.website && /^https?:\/\//.test(activePoi.website)) {
      const a = document.createElement('a')
      a.href = activePoi.website
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = `${poiText.website} ↗`
      body.append(a)
    }
    // photo and rating are the source's: credit and link to the place there
    if ((photos.length || activePoi.rating != null) && activePoi.source && /^https?:\/\//.test(activePoi.source)) {
      const credit = document.createElement('a')
      credit.className = 'poi-card-credit'
      credit.href = activePoi.source
      credit.target = '_blank'
      credit.rel = 'noopener noreferrer'
      credit.textContent = `${poiText.source} ↗`
      body.append(credit)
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
      body.append(actions, list)
    }
    // open the card on the side of the pin with more room, shifted sideways near an edge, and
    // no taller than that room (the rest scrolls inside the card): never cut off by the map edge
    const m = map.current
    const open = () => {
      pendingOpen.current = null
      const at = m.project(activePoi.point)
      const { clientWidth: w, clientHeight: h } = m.getContainer()
      const gap = 12
      const below = h - at.y - gap - 40 // the attribution sits at the bottom edge
      const above = at.y - gap
      // the corner of the card sits on the pin: down and to the right if there is room, else mirrored
      const right = w - at.x < POPUP_WIDTH + gap && at.x > w - at.x
      const bottom = below < Math.min(above, 320)
      box.style.maxHeight = `${Math.max(120, Math.floor(bottom ? above : below))}px`
      const popup = new lib.Popup({
        closeButton: pinned,
        closeOnClick: false,
        closeOnMove: false,
        anchor: `${bottom ? 'bottom' : 'top'}-${right ? 'right' : 'left'}` as PositionAnchor,
        offset: [right ? LOGO_CENTRE : -LOGO_CENTRE, bottom ? LOGO_CENTRE : -LOGO_CENTRE],
        maxWidth: `${POPUP_WIDTH}px`,
        className: `${pinned ? 'poi-popup is-pinned' : 'poi-popup'}${instant ? ' is-instant' : ''}`,
      })
        .setLngLat(activePoi.point)
        .setDOMContent(box)
        .addTo(m)
      const btn = popup.getElement()?.querySelector('.maplibregl-popup-close-button')
      btn?.setAttribute('aria-label', poiText.close)
      btn?.setAttribute('title', poiText.close)
      // the close button folds the card back into its pin instead of removing it at once
      btn?.addEventListener(
        'click',
        (e) => {
          e.stopImmediatePropagation()
          e.preventDefault()
          setPoiPinned(null)
          setPoiHover(null)
        },
        true,
      )
      popup.on('close', () => {
        if (poiPopup.current === popup) setPoiPinned(null)
      })
      poiPopup.current = popup
    }
    // a pinned card opens after the map has moved to its pin: zoom in, then the card unfolds
    if (pinned && !instant && !reducedMotion()) {
      pendingOpen.current = open
      m.once('moveend', open)
      m.easeTo({
        center: activePoi.point,
        // the pin settles up and to the left of the middle: the card grows to the right and down
        offset: [-Math.round(m.getContainer().clientWidth * 0.18), -Math.round(m.getContainer().clientHeight * 0.2)],
        zoom: Math.max(m.getZoom(), POI_ZOOM),
        duration: tokenMs('--motion-zoom', 650),
        essential: true,
      })
      // a map that is already there does not fire moveend
      if (!m.isMoving()) {
        m.off('moveend', open)
        open()
      }
    } else open()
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

  // card of a LoD2 building (LGL data, N46): function, heights and the data source
  useEffect(() => {
    lglCardRef.current = (b, point, wg = false) => {
      const lib = ml.current
      if (!lib || !map.current || !lglText) return
      buildingPopup.current?.remove()
      const m = (x: number) => x.toFixed(1)
      const box = document.createElement('div')
      box.className = 'poi-card building-card'
      box.dataset.testid = wg ? 'lgl-wg-card' : 'lgl-building-card'
      const add = (cls: string, text: string) => {
        const el = document.createElement('p')
        el.className = cls
        el.textContent = text
        box.append(el)
      }
      if (wg) add('poi-card-detail', lglText.wgHouse)
      add('poi-card-title', b.functionLabel ?? b.function ?? lglText.building)
      if (b.address) add('poi-card-detail', b.address)
      const ground = b.groundZ
      if (b.measuredHeight != null) add('poi-card-open', lglText.height(m(b.measuredHeight)))
      if (b.storeys != null) add('poi-card-detail', lglText.storeys(b.storeys))
      if (ground != null) {
        add('poi-card-detail', lglText.ridge(m(b.ridgeZ - ground)))
        add('poi-card-detail', lglText.eave(m(b.eaveZ - ground)))
        add('poi-card-detail', lglText.ground(m(ground)))
      }
      if (b.roofLabel ?? b.roof) add('poi-card-detail', `${lglText.roof}: ${b.roofLabel ?? b.roof}`)
      add('poi-card-credit', `${lglText.source} · ${b.id}`)
      const popup = new lib.Popup({ offset: 6, maxWidth: '280px', className: 'poi-popup is-pinned' })
        .setLngLat(point)
        .setDOMContent(box)
        .addTo(map.current)
      const btn = popup.getElement()?.querySelector('.maplibregl-popup-close-button')
      btn?.setAttribute('aria-label', lglText.close)
      btn?.setAttribute('title', lglText.close)
      buildingPopup.current = popup
    }
  }, [lglText])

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
      // the WG marker is a pin standing on its point (38 px): open the card clear of it, never
      // over it (a card over the pin swallowed the click)
      offset: { top: [0, 8], bottom: [0, -44], left: [18, -19], right: [-18, -19], center: [0, -44], 'top-left': [10, 6], 'top-right': [-10, 6], 'bottom-left': [10, -44], 'bottom-right': [-10, -44] },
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
        // a pin like the mockup's (design.md §6.2); the shape is an inner element because
        // MapLibre moves the button with its own transform
        const shape = document.createElement('span')
        shape.className = 'pin-shape'
        shape.setAttribute('aria-hidden', 'true')
        const label = document.createElement('span')
        label.className = 'pin-text'
        label.textContent = mk.text
        el.append(shape, label)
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
        return new lib.Marker({ element: el, anchor: 'bottom' }).setLngLat(mk.point).addTo(map.current!)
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
