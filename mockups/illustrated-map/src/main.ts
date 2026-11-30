import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MlMap, Marker } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

import { cellRing, type LonLat } from '../../../web/src/geo/laea.ts'
import { fitWash, hatch, INK, pinSvg, profileSvg, tree, wash, washTile } from './art.ts'
import { loadData, type Data } from './data.ts'
import {
  betterThan,
  cellAt,
  climb,
  distanceM,
  fakeRoute,
  grow,
  hull,
  MOCK_AREAS,
  mockFit,
  profile,
  smooth,
  trips,
  type Place,
  type Trip,
} from './mock.ts'
import { BUILDING_SCALE, illustratedStyle, TERRAIN_EXAGGERATION } from './style.ts'
import './styles.css'

type View = '3d' | 'flat'
type Mode = 'find' | 'check'

const params = new URLSearchParams(location.search)
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
const nav = navigator as Navigator & { deviceMemory?: number }
/** weak devices start flat; the toggle still offers 3D */
const weak = (nav.deviceMemory ?? 8) < 4 || (navigator.hardwareConcurrency ?? 8) < 4
let view: View = (params.get('view') as View) ?? (weak ? 'flat' : '3d')
let mode: Mode = params.get('mode') === 'check' ? 'check' : 'find'
const WASH_BBOX: [number, number, number, number] = [8.98, 48.48, 9.12, 48.56]

const CAMERA: Record<View, { center: LonLat; zoom: number; pitch: number; bearing: number }> = {
  '3d': { center: [9.0545, 48.5195], zoom: 13.75, pitch: 62, bearing: -24 },
  flat: { center: [9.0525, 48.5225], zoom: 13.3, pitch: 0, bearing: 0 },
}
const mobile = matchMedia('(max-width: 640px)').matches
if (mobile) {
  CAMERA['3d'].zoom -= 0.9
  CAMERA.flat.zoom -= 0.9
}

const HILLS: [string, LonLat][] = [
  ['Schlossberg', [9.0502, 48.5193]],
  ['Österberg', [9.0668, 48.5198]],
  ['Spitzberg', [9.0105, 48.5115]],
  ['Morgenstelle', [9.0365, 48.5398]],
  ['Wanne', [9.0705, 48.5345]],
  ['Schnarrenberg', [9.0395, 48.5318]],
]
const RIVERS: [string, LonLat][] = [
  ['N e c k a r', [9.0715, 48.5155]],
  ['A m m e r t a l', [9.0255, 48.5222]],
]

// ---- state --------------------------------------------------------------------------------------

interface CellInfo {
  id: string
  point: LonLat
  fit: number
  trips: Trip[]
}
interface TopArea {
  name: string
  fit: number
  ring: LonLat[]
  centre: LonLat
  reasons: { text: string; weak?: boolean }[]
}

let data: Data
let places: Place[] = []
let cells = new Map<string, CellInfo>()
let allFits: number[] = []
let areas: TopArea[] = []
let live = false
let pin: { point: LonLat; info: CellInfo; route: LonLat[]; prof: number[] } | null = null
const layersOn: Record<string, boolean> = { top: true, campus: true, climb: true, bus: true, fit: true }
let pinMarker: Marker | null = null

maplibregl.setWorkerUrl(workerUrl)
const demTiles = `${location.origin}${import.meta.env.BASE_URL}data/dem/{z}/{x}/{y}.webp`
const map: MlMap = new maplibregl.Map({
  container: 'map',
  style: illustratedStyle(demTiles),
  ...CAMERA[view],
  maxPitch: 72,
  minZoom: 11.5,
  maxZoom: 17.5,
  maxBounds: [
    [8.93, 48.45],
    [9.17, 48.59],
  ],
  attributionControl: false,
  canvasContextAttributes: { antialias: true },
})
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right')

// images the style asks for are drawn on demand
const LAND: Record<string, string> = {
  paper: '#F3F0E8',
  farmland: '#ECE4C9',
  meadow: '#E1E5C5',
  orchard: '#D9DFBA',
  residential: '#EEE8DA',
  forest: '#B5C39B',
}
map.on('styleimagemissing', (e) => {
  const id = e.id
  if (id.startsWith('wash-')) map.addImage(id, wash(LAND[id.slice(5)] ?? LAND.paper, id.length * 97))
  else if (id.startsWith('tree-')) map.addImage(id, tree(Number(id.slice(5))), { pixelRatio: 2 })
})

// ---- model --------------------------------------------------------------------------------------

function buildPlaces(d: Data): Place[] {
  const campus = (id: string) => d.places.campus.find((c) => c.id === id)
  const mensa = d.places.mensa.find((m) => m.id === 'mensa_wilhelmstrasse') ?? d.places.mensa[0]
  const out: Place[] = []
  const m = campus('morgenstelle')
  const t = campus('tal')
  if (m) out.push({ id: 'morgenstelle', name: 'Campus Morgenstelle', short: 'Morgenstelle', point: m.point, weight: 0.38 })
  if (t) out.push({ id: 'tal', name: 'Campus Tal (Neue Aula)', short: 'Tal', point: t.point, weight: 0.24 })
  if (mensa) out.push({ id: 'mensa', name: mensa.name, short: 'Mensa', point: mensa.point, weight: 0.18 })
  if (d.places.station.point) out.push({ id: 'hbf', name: 'Tübingen Hbf', short: 'Hbf', point: d.places.station.point, weight: 0.2 })
  return out
}

/** Live fits from a local API (`make up`) if it answers within 1.5 s; otherwise null. */
async function liveFits(): Promise<Record<string, [number | null, number]> | null> {
  try {
    const r = await fetch('/api/fit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        modes: ['walk', 'bike', 'transit'],
        destinations: { campus_site: { importance: 3 }, mensa: { importance: 2 }, main_station: { importance: 1 } },
      }),
      signal: AbortSignal.timeout(1500),
    })
    if (!r.ok) return null
    const j = (await r.json()) as { cells?: Record<string, [number | null, number]> }
    return j.cells && Object.keys(j.cells).length ? j.cells : null
  } catch {
    return null
  }
}

function computeCells(d: Data, liveCells: Record<string, [number | null, number]> | null) {
  cells = new Map()
  for (const [id, lon, lat] of d.cells) {
    const point: LonLat = [lon, lat]
    const ts = trips(point, places, d.elevation)
    const lf = liveCells?.[id]?.[0]
    const fit = lf ?? mockFit(ts, id)
    cells.set(id, { id, point, fit, trips: ts })
  }
  allFits = [...cells.values()].map((c) => c.fit)
}

const fmtTrip = (t: Trip) =>
  `${t.place.short} ${t.minutes} min ${t.mode === 'bus' ? 'by bus' : t.mode === 'bike' ? 'by bike' : 'on foot'}`

function computeAreas(): TopArea[] {
  const scored = MOCK_AREAS.map((a) => {
    const near = [...cells.values()].filter((c) => distanceM(c.point, a.centre) < 520)
    const fits = near.map((c) => c.fit).sort((x, y) => y - x)
    const top = fits.slice(0, Math.max(1, Math.ceil(fits.length / 2)))
    const fit = top.length ? Math.round(top.reduce((s, f) => s + f, 0) / top.length) : 0
    return { a, near, fit }
  })
    .filter((x) => x.near.length >= 6)
    .sort((x, y) => y.fit - x.fit)
    .slice(0, 3)
  return scored.map(({ a, near, fit }) => {
    const good = near.filter((c) => c.fit >= fit - 12)
    const ring = grow(smooth(hull((good.length >= 3 ? good : near).map((c) => c.point)), 3), 70)
    const ts = trips(a.centre, places, data.elevation)
    const byShort = (s: string) => ts.find((t) => t.place.id === s)
    const reasons: TopArea['reasons'] = []
    const m = byShort('morgenstelle')
    if (m) reasons.push({ text: `${fmtTrip(m)}${m.mode === 'bike' && m.climbM > 10 ? `, ↑ ${m.climbM} m` : ''}` })
    const fast = ts.filter((t) => t.place.id !== 'morgenstelle').sort((x, y) => x.minutes - y.minutes)
    for (const t of fast.slice(0, 2)) reasons.push({ text: fmtTrip(t) })
    if (m && m.climbM > 40) reasons.push({ text: `Steep ride up: ↑ ${m.climbM} m to Morgenstelle`, weak: true })
    return { name: a.name, fit, ring: [...ring, ring[0]], centre: a.centre, reasons }
  })
}

// ---- map layers ---------------------------------------------------------------------------------

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features })

function addDataLayers() {
  map.addImage('hatch-top', hatch(INK.petrolDark, 12, 2.6, 0.75), { pixelRatio: 2 })
  map.addImage('hatch-climb', hatch(INK.climb, 12, 1.5, 0.6, true), { pixelRatio: 2 })

  // fit wash: watercolour glaze under the relief shading, so hills shade it too
  const field = fitWash([...cells.values()].map((c) => ({ lon: c.point[0], lat: c.point[1], fit: c.fit })), WASH_BBOX)
  maplibregl.addProtocol('wash', async (params) => {
    const [z, x, y] = params.url.replace('wash://', '').split('/').map(Number)
    return { data: await washTile(field, z, x, y) }
  })
  map.addSource('fitwash', { type: 'raster', tiles: ['wash://{z}/{x}/{y}'], tileSize: 256, bounds: WASH_BBOX, minzoom: 10, maxzoom: 15 })
  map.addLayer({ id: 'fitwash', type: 'raster', source: 'fitwash', paint: { 'raster-opacity': 1, 'raster-fade-duration': 150, 'raster-resampling': 'linear' } }, 'hillshade')

  // bike climbs > 40 m to Morgenstelle: dotted hatch over the cells
  const climbCells = [...cells.values()].filter((c) => (c.trips.find((t) => t.place.id === 'morgenstelle')?.climbM ?? 0) > 40)
  map.addSource('climb', {
    type: 'geojson',
    data: fc(climbCells.flatMap((c) => {
      const r = cellRing(c.id)
      return r ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'Polygon' as const, coordinates: [r] } }] : []
    })),
  })
  map.addLayer({ id: 'climb', type: 'fill', source: 'climb', paint: { 'fill-pattern': 'hatch-climb', 'fill-opacity': 0.75 } }, 'path')

  // top areas: diagonal hatch + dashed outline
  map.addSource('areas', {
    type: 'geojson',
    data: fc(areas.map((a, i) => ({ type: 'Feature', properties: { rank: i + 1 }, geometry: { type: 'Polygon', coordinates: [a.ring] } }))),
  })
  map.addLayer({ id: 'areas-fill', type: 'fill', source: 'areas', paint: { 'fill-pattern': 'hatch-top' } }, 'path')
  map.addLayer({
    id: 'areas-line',
    type: 'line',
    source: 'areas',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': INK.petrolDark, 'line-width': 1.8, 'line-dasharray': [2.4, 1.8] },
  })

  // bus lines: dashed slate
  map.addSource('bus', { type: 'geojson', data: data.bus })
  map.addLayer({
    id: 'bus',
    type: 'line',
    source: 'bus',
    layout: { 'line-join': 'round' },
    paint: { 'line-color': INK.bus, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 16, 2.4], 'line-dasharray': [3, 2.2], 'line-opacity': 0.7 },
  })

  // houses: cream walls, stepped warm roofs (two slabs read as a gable at an angle)
  map.addSource('buildings', { type: 'geojson', data: data.buildings })
  map.addLayer({
    id: 'walls',
    type: 'fill-extrusion',
    source: 'buildings',
    minzoom: 12.5,
    filter: ['==', ['get', 'part'], 'wall'],
    paint: {
      'fill-extrusion-color': ['case', ['==', ['get', 'landmark'], 1], '#F4E6CC', '#FBF7EE'],
      'fill-extrusion-height': ['*', ['get', 'top'], BUILDING_SCALE],
      'fill-extrusion-base': 0,
      'fill-extrusion-vertical-gradient': true,
    },
  })
  map.addLayer({
    id: 'roofs',
    type: 'fill-extrusion',
    source: 'buildings',
    minzoom: 12.5,
    filter: ['==', ['get', 'part'], 'roof'],
    paint: {
      'fill-extrusion-color': ['coalesce', ['get', 'roof'], '#A95A44'],
      'fill-extrusion-height': ['*', ['get', 'top'], BUILDING_SCALE],
      'fill-extrusion-base': ['*', ['get', 'base'], BUILDING_SCALE],
    },
  })

  // trees: billboard sprites, nearer ones drawn on top
  map.addSource('trees', { type: 'geojson', data: data.trees })
  const treeLayout = (scale: number) => ({
    'icon-image': ['concat', 'tree-', ['to-string', ['get', 'v']]],
    'icon-size': ['interpolate', ['linear'], ['zoom'], 12.5, ['*', 0.14 * scale, ['get', 's']], 14, ['*', 0.26 * scale, ['get', 's']], 16.5, ['*', 0.7 * scale, ['get', 's']]],
    'icon-anchor': 'bottom',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
    'icon-pitch-alignment': 'viewport',
    'icon-rotation-alignment': 'viewport',
    'symbol-z-order': 'viewport-y',
  }) as maplibregl.SymbolLayerSpecification['layout']
  // a quarter of the trees while zoomed out (the forest fill carries the rest), all when close
  map.addLayer({ id: 'trees-sparse', type: 'symbol', source: 'trees', minzoom: 12.5, maxzoom: 14.8, filter: ['==', ['get', 'd'], 0], layout: treeLayout(1.15) })
  map.addLayer({ id: 'trees', type: 'symbol', source: 'trees', minzoom: 14.8, layout: treeLayout(1) })

  // route of the pinned place (Check): dashed, draped over the relief (draped layers must sit
  // below the extrusions and symbols, or terrain does not drape them)
  map.addSource('route', { type: 'geojson', data: fc([]) })
  map.addLayer({
    id: 'route-casing',
    type: 'line',
    source: 'route',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#FBF8F1', 'line-width': 8, 'line-opacity': 0.9 },
  }, 'walls')
  map.addLayer({
    id: 'route',
    type: 'line',
    source: 'route',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': INK.campus, 'line-width': 4.2, 'line-dasharray': [0.1, 1.8] },
  }, 'walls')
}

function domMarker(html: string, cls: string, point: LonLat, anchor: maplibregl.PositionAnchor = 'center') {
  const el = document.createElement('div')
  el.className = cls
  el.innerHTML = html
  return new maplibregl.Marker({ element: el, anchor }).setLngLat(point).addTo(map)
}

let areaMarkers: Marker[] = []
let campusMarkers: Marker[] = []
function addMarkers() {
  for (const [name, p] of HILLS) domMarker(name, 'lbl lbl-hill', p)
  for (const [name, p] of RIVERS) domMarker(name, 'lbl lbl-river', p)
  areaMarkers = areas.map((a, i) => domMarker(`<i>${i + 1}</i>${a.name}`, 'lbl lbl-area', a.centre))
  campusMarkers = places.flatMap((p) => {
    const pinM = domMarker(pinSvg(p.id === 'hbf' ? INK.bus : INK.campus, p.id === 'mensa' ? 'Me' : p.short[0]), 'pin', p.point, 'bottom')
    pinM.getElement().title = p.name
    const lbl = domMarker(p.short, 'lbl lbl-place', p.point, 'top')
    return [pinM, lbl]
  })
}

function setVisible(ids: string[], on: boolean) {
  for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
}

function applyLayerToggles() {
  setVisible(['areas-fill', 'areas-line'], layersOn.top && mode === 'find')
  areaMarkers.forEach((m) => (m.getElement().style.display = layersOn.top && mode === 'find' ? '' : 'none'))
  campusMarkers.forEach((m) => (m.getElement().style.display = layersOn.campus ? '' : 'none'))
  setVisible(['climb'], layersOn.climb)
  setVisible(['bus'], layersOn.bus)
  setVisible(['fitwash'], layersOn.fit)
}

// ---- view ---------------------------------------------------------------------------------------

let orbiting = false
function setView(v: View, animate = true) {
  view = v
  if (v === '3d') map.setTerrain({ source: 'dem', exaggeration: TERRAIN_EXAGGERATION })
  else map.setTerrain(null)
  const cam = pin && mode === 'check' ? routeCamera(pin.route) : CAMERA[v]
  if (animate && !reducedMotion) map.easeTo({ ...cam, duration: 1800, easing: easeInOut })
  else map.jumpTo(cam)
  if (v === 'flat') stopOrbit()
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === v)))
  const orbitBtn = document.getElementById('orbit') as HTMLButtonElement
  orbitBtn.disabled = v === 'flat' || reducedMotion
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

function routeCamera(route: LonLat[]) {
  const lons = route.map((p) => p[0])
  const lats = route.map((p) => p[1])
  const centre: LonLat = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2]
  const span = distanceM([Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)])
  // below z13.3 the coarser DEM tiles show seams, so long routes are cropped rather than zoomed out
  const zoom = Math.max(13.3, Math.min(15.2, 15.9 - Math.log2(Math.max(400, span) / 400))) - (mobile ? 0.8 : 0)
  return view === '3d'
    ? { center: centre, zoom, pitch: 56, bearing: CAMERA['3d'].bearing }
    : { center: centre, zoom: zoom - 0.3, pitch: 0, bearing: 0 }
}

let orbitFrame = 0
function orbit() {
  map.setBearing(map.getBearing() + 0.04)
  orbitFrame = requestAnimationFrame(orbit)
}
function stopOrbit() {
  if (!orbiting) return
  orbiting = false
  cancelAnimationFrame(orbitFrame)
  document.getElementById('orbit')!.setAttribute('aria-pressed', 'false')
}

// ---- card ---------------------------------------------------------------------------------------

const card = document.getElementById('card')!
let collapsed = mobile

function legendItem(key: string, sw: string, label: string, extra = '') {
  return `<li><button type="button" data-layer="${key}" aria-pressed="${layersOn[key]}"><span class="sw ${sw}">${key === 'campus' ? '<i></i>' : ''}</span>${label}${extra ? `<small>${extra}</small>` : ''}</button></li>`
}

function renderCard() {
  const source = live ? '<span class="tag live">Live fit · mock times</span>' : '<span class="tag" title="See src/mock.ts">Mock data</span>'
  const head = `
    <button type="button" class="grip" aria-label="${collapsed ? 'Expand' : 'Collapse'} panel" aria-expanded="${!collapsed}"></button>
    <div class="card-head"><p class="eyebrow">reach · Tübingen</p>${source}</div>
    <div class="tabs" role="group" aria-label="Mode">
      <button type="button" data-mode="find" aria-pressed="${mode === 'find'}">Find</button>
      <button type="button" data-mode="check" aria-pressed="${mode === 'check'}">Check</button>
    </div>`
  const legend = `<ul class="legend">
      ${mode === 'find' ? legendItem('top', 'sw-top', 'Top areas') : ''}
      ${legendItem('campus', 'sw-campus', 'Your campus', 'Morgenstelle · Tal')}
      ${legendItem('climb', 'sw-climb', 'Bike climbs > 40 m', 'to Morgenstelle')}
      ${legendItem('bus', 'sw-bus', 'Bus lines')}
      ${legendItem('fit', 'sw-fit', 'Fit for you', 'low → high')}
    </ul>`
  const profileLine = 'Biology student · 3 days Morgenstelle, 2 days Tal · walks, bikes, takes the bus'
  let body = ''
  if (mode === 'find') {
    const best = areas[0]
    body = `
      <h1>Top areas for you</h1>
      <p class="lede">${profileLine}</p>
      ${legend}
      <ol class="areas">${areas
        .map(
          (a, i) => `<li><button type="button" data-area="${i}" aria-label="${i + 1}. ${a.name}, fit ${a.fit}">
            <span class="rank">${String(i + 1).padStart(2, '0')}</span><span class="area-name">${a.name}</span><span class="area-fit">${a.fit}</span>
            <ul class="reasons">${a.reasons.map((r) => `<li${r.weak ? ' class="weak"' : ''}>${r.text}</li>`).join('')}</ul>
          </button></li>`,
        )
        .join('')}</ol>
      ${best ? `<div class="big"><span class="big-num">${best.fit}</span><span class="big-label"><b>Fit · ${best.name}</b>best area for your week</span></div>` : ''}`
  } else if (!pin) {
    body = `<h1>Check a place</h1><p class="lede">${profileLine}</p>
      <p class="hint">Tap the map to drop a pin. You get the fit, every trip and the climb by bike.</p>${legend}`
  } else {
    const p = pin
    const m = p.info.trips.find((t) => t.place.id === 'morgenstelle')
    const upRoute = climb(p.prof)
    body = `
      <h1>Your place ${p.info.fit >= 70 ? 'fits well' : p.info.fit >= 45 ? 'fits' : 'is far from your week'}</h1>
      <p class="lede">Cell ${p.info.id.replace('CRS3035RES100m', '')} · better than ${betterThan(p.info.fit, allFits)} % of places · fit ${p.info.fit}</p>
      <table class="trips"><tbody>${p.info.trips
        .map(
          (t) => `<tr><td>${t.place.name}<br><span class="mode">${t.mode === 'bus' ? 'bus' : t.mode === 'bike' ? 'bike' : 'walk'}</span>${t.mode === 'bike' && t.climbM > 5 ? ` <span class="up">↑ ${t.climbM} m</span>` : ''}</td><td>${t.minutes} min</td></tr>`,
        )
        .join('')}</tbody></table>
      <div class="profile"><p>↑ ${upRoute} m to Morgenstelle by bike</p>${profileSvg(p.prof)}</div>
      ${legend}
      ${m ? `<div class="big"><span class="big-num">${m.minutes}</span><span class="big-label"><b>min to Morgenstelle</b>${m.mode === 'bike' ? 'by bike' : m.mode === 'bus' ? 'by bus' : 'on foot'} · fit ${p.info.fit}</span></div>` : ''}`
  }
  const note = `<p class="note">Design mockup. ${live ? 'Fits from the local API; ' : 'Fits, '}times, climbs and the route line are mock values (straight-line estimates, src/mock.ts), not reach results.</p>`
  card.innerHTML = head + body + note
  card.classList.toggle('collapsed', collapsed)
}

card.addEventListener('click', (e) => {
  const t = e.target as HTMLElement
  const layer = t.closest<HTMLElement>('[data-layer]')?.dataset.layer
  const m = t.closest<HTMLElement>('[data-mode]')?.dataset.mode as Mode | undefined
  const area = t.closest<HTMLElement>('[data-area]')?.dataset.area
  if (t.closest('.grip')) {
    collapsed = !collapsed
    renderCard()
  } else if (layer) {
    layersOn[layer] = !layersOn[layer]
    applyLayerToggles()
    renderCard()
  } else if (m && m !== mode) setMode(m)
  else if (area !== undefined) {
    const a = areas[Number(area)]
    stopOrbit()
    map.flyTo({ center: a.centre, zoom: mobile ? 14.2 : 15, pitch: view === '3d' ? 60 : 0, bearing: view === '3d' ? CAMERA['3d'].bearing : 0, duration: reducedMotion ? 0 : 2200, essential: true })
  }
})

function setMode(m: Mode) {
  mode = m
  if (m === 'find') {
    pin = null
    pinMarker?.remove()
    pinMarker = null
    ;(map.getSource('route') as GeoJSONSource | undefined)?.setData(fc([]))
  }
  map.getCanvas().style.cursor = m === 'check' ? 'crosshair' : ''
  applyLayerToggles()
  renderCard()
}

function checkAt(point: LonLat) {
  const id = cellAt(point)
  const info: CellInfo = cells.get(id) ?? (() => {
    const ts = trips(point, places, data.elevation)
    return { id, point, fit: mockFit(ts, id), trips: ts }
  })()
  const target = places.find((p) => p.id === 'morgenstelle') ?? places[0]
  const route = fakeRoute(point, target.point, 60)
  pin = { point, info, route, prof: profile(data.elevation, route, 60) }
  pinMarker?.remove()
  pinMarker = domMarker(pinSvg('#26476B', 'A'), 'pin', point, 'bottom')
  ;(map.getSource('route') as GeoJSONSource).setData(fc([{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route } }]))
  if (!reducedMotion) map.easeTo({ ...routeCamera(route), duration: 1600, easing: easeInOut })
  collapsed = false
  renderCard()
}

// ---- interaction --------------------------------------------------------------------------------

const tip = document.getElementById('tip')!
let tipFrame = 0
map.on('mousemove', (e) => {
  cancelAnimationFrame(tipFrame)
  tipFrame = requestAnimationFrame(() => {
    const c = cells.get(cellAt([e.lngLat.lng, e.lngLat.lat]))
    if (!c) {
      tip.hidden = true
      return
    }
    const m = c.trips.find((t) => t.place.id === 'morgenstelle')
    const h = c.trips.find((t) => t.place.id === 'hbf') ?? c.trips[1]
    tip.innerHTML = `<b>${c.fit}</b> fit<br>${[m, h].filter(Boolean).map((t) => fmtTrip(t!)).join('<br>')}`
    tip.style.left = `${e.point.x}px`
    tip.style.top = `${e.point.y}px`
    tip.hidden = false
  })
})
map.on('mouseout', () => (tip.hidden = true))
map.on('click', (e) => {
  if (mode !== 'check') return
  checkAt([e.lngLat.lng, e.lngLat.lat])
})
for (const ev of ['mousedown', 'touchstart', 'wheel'] as const) map.on(ev, stopOrbit)

document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
  b.addEventListener('click', () => setView(b.dataset.view as View)),
)
document.getElementById('orbit')!.addEventListener('click', (e) => {
  if (orbiting) return stopOrbit()
  orbiting = true
  ;(e.currentTarget as HTMLElement).setAttribute('aria-pressed', 'true')
  orbit()
})

function renderAttribution() {
  const lgl = data.demAttribution.some((a) => a.source?.startsWith('debw'))
  const glo = data.demAttribution.some((a) => a.source === 'glo30')
  document.getElementById('attrib')!.innerHTML = [
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL)',
    'Elevation <a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
    lgl ? 'DGM: <a href="https://www.lgl-bw.de">LGL BW</a>, <a href="https://www.govdata.de/dl-de/by-2-0">dl-de/by-2-0</a>' : '',
    glo ? 'Copernicus GLO-30 (ESA/EU)' : '',
  ].filter(Boolean).join(' · ')
}

// ---- start --------------------------------------------------------------------------------------

const styleReady = new Promise<void>((r) => map.once('load', () => r()))
Promise.all([loadData(), liveFits(), styleReady])
  .then(([d, liveCells]) => {
    data = d
    live = !!liveCells
    places = buildPlaces(d)
    computeCells(d, liveCells)
    areas = computeAreas()
    addDataLayers()
    addMarkers()
    renderAttribution()
    setView(view, false)
    setMode(mode)
    if (params.get('pin')) {
      const [lon, lat] = params.get('pin')!.split(',').map(Number)
      checkAt([lon, lat])
    }
    map.once('idle', () => {
      document.getElementById('loading')!.hidden = true
      document.body.dataset.ready = '1'
    })
  })
  .catch((err: unknown) => {
    console.error(err)
    document.getElementById('loading')!.textContent = String(err instanceof Error ? err.message : err)
  })

// expose for debugging and screenshots
Object.assign(window, { reachMockup: { map, setView, setMode, checkAt } })
