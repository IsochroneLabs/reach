/**
 * The 3D parts of the illustrated map (design.md §6.1, notes N37): watercolour images, the fit
 * wash, houses with lit walls and stepped roofs, tree sprites, and the switch between the 3D view
 * (terrain, pitch) and the flat one. MapView.tsx calls these; they know nothing about Find or Check.
 */
import type { GeoJSONSource, Map as MlMap, RasterTileSource, TerrainSpecification } from 'maplibre-gl'

import { MAP_3D_BEARING, MAP_3D_PITCH, MAP_3D_ZOOM_IN } from '../settings'
import { fitWash, tree, wash, washTile, type WashCell, type WashField } from './art'
import type { FC } from './data'
import { houseHeight, TERRAIN_EXAGGERATION } from './style'

type Lib = typeof import('maplibre-gl')
export type MapViewMode = '3d' | 'flat'

/** Watercolour ground of each land cover kind (design.md §6.1). */
const LAND: Record<string, string> = {
  paper: '#F3F0E8',
  farmland: '#ECE4C9',
  meadow: '#E1E5C5',
  orchard: '#D9DFBA',
  residential: '#EEE8DA',
  forest: '#B5C39B',
}

function addImage(m: MlMap, id: string) {
  if (m.hasImage(id)) return
  if (id.startsWith('wash-')) m.addImage(id, wash(LAND[id.slice(5)] ?? LAND.paper, id.length * 97))
  else if (id.startsWith('tree-')) m.addImage(id, tree(Number(id.slice(5))), { pixelRatio: 2 })
}

/**
 * The watercolour patterns and tree sprites are drawn on canvas. All of them are added as soon as
 * the style has loaded, before the first tile: an image added only when a tile asks for it
 * (`styleimagemissing`) was missing for good in tiles that were already being laid out, which
 * left a whole tile without its fills (and smeared stripes on the terrain).
 */
export function provideImages(m: MlMap) {
  const ids = [...Object.keys(LAND).map((k) => `wash-${k}`), 'tree-0', 'tree-1', 'tree-2']
  m.once('style.load', () => ids.forEach((id) => addImage(m, id)))
  m.on('styleimagemissing', (e) => addImage(m, e.id))
}

// ---- fit wash -----------------------------------------------------------------------------------

/** The current wash; the tile protocol reads it, so one registration serves every map instance. */
let field: WashField | null = null
let version = 0
let protocol = false
const PROTOCOL = 'reachwash'

async function emptyTile(): Promise<ArrayBuffer> {
  const c = new OffscreenCanvas(1, 1)
  return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

/**
 * Raster source of the wash, served tile by tile from the painted field: raster tiles drape
 * cleanly on the terrain (one large image source smeared into stripes, mockup N36).
 */
export function addWashLayer(lib: Lib, m: MlMap, bbox: [number, number, number, number], beforeId?: string) {
  if (!protocol) {
    protocol = true
    lib.addProtocol(PROTOCOL, async (params) => {
      const [, z, x, y] = params.url.replace(`${PROTOCOL}://`, '').split('/').map(Number)
      return { data: field ? await washTile(field, z, x, y) : await emptyTile() }
    })
  }
  m.addSource('fitwash', {
    type: 'raster',
    tiles: [`${PROTOCOL}://${version}/{z}/{x}/{y}`],
    tileSize: 256,
    bounds: bbox,
    minzoom: 10,
    maxzoom: 15,
  })
  m.addLayer(
    { id: 'fitwash', type: 'raster', source: 'fitwash', paint: { 'raster-fade-duration': 150, 'raster-resampling': 'linear' } },
    beforeId,
  )
}

/** Repaint the wash for new cell fits (a profile change). */
export function updateWash(m: MlMap, cells: WashCell[], bbox: [number, number, number, number]) {
  field = cells.length ? fitWash(cells, bbox) : null
  version += 1
  ;(m.getSource('fitwash') as RasterTileSource | undefined)?.setTiles([`${PROTOCOL}://${version}/{z}/{x}/{y}`])
}

// ---- houses and trees ---------------------------------------------------------------------------

/**
 * Houses and trees on top of every draped layer (with terrain, layers above extrusions and
 * symbols are not draped). Walls are cream and lit by the map light, roofs two stepped slabs.
 */
export function addHousesAndTrees(m: MlMap, buildings: FC, trees: FC) {
  if (m.getSource('buildings')) {
    ;(m.getSource('buildings') as GeoJSONSource).setData(buildings as never)
    ;(m.getSource('trees') as GeoJSONSource).setData(trees as never)
    return
  }
  m.addSource('buildings', { type: 'geojson', data: buildings as never })
  // 2D: the houses as plain footprints (setHouseView), no walls, shadows or trees
  m.addLayer(
    {
      id: 'footprints',
      type: 'fill',
      source: 'buildings',
      minzoom: 13.5,
      filter: ['==', ['get', 'part'], 'wall'],
      layout: { visibility: 'none' },
      paint: {
        'fill-color': ['case', ['==', ['get', 'landmark'], 1], '#E4D6BD', '#E9E2D6'],
        'fill-outline-color': '#C2B7A5',
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0, 14.5, 1],
      },
    },
    m.getLayer('university-fill') ? 'university-fill' : undefined,
  )
  // soft ground shadow of every house, away from the light (south-west → north-east); draped, so
  // it sits below the routes and outlines that MapView adds before it
  const below = m.getLayer('university-fill') ? 'university-fill' : undefined
  m.addLayer(
    {
      id: 'house-shadow',
      type: 'fill',
      source: 'buildings',
      minzoom: 13,
      filter: ['==', ['get', 'part'], 'wall'],
      paint: {
        'fill-color': '#5A4632',
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.14, 16, 0.2],
        'fill-translate': ['interpolate', ['linear'], ['zoom'], 13, ['literal', [1, -1.4]], 17, ['literal', [9, -13]]],
        'fill-translate-anchor': 'map',
        'fill-antialias': false,
      },
    },
    below,
  )
  m.addLayer({
    id: 'walls',
    type: 'fill-extrusion',
    source: 'buildings',
    minzoom: 12.5,
    filter: ['==', ['get', 'part'], 'wall'],
    paint: {
      'fill-extrusion-color': ['case', ['==', ['get', 'landmark'], 1], '#F6EAD3', '#FDFAF3'],
      'fill-extrusion-height': houseHeight('top') as never,
      'fill-extrusion-base': 0,
      'fill-extrusion-vertical-gradient': true,
    },
  })
  m.addLayer({
    id: 'roofs',
    type: 'fill-extrusion',
    source: 'buildings',
    minzoom: 12.5,
    filter: ['==', ['get', 'part'], 'roof'],
    paint: {
      'fill-extrusion-color': ['coalesce', ['get', 'roof'], '#A95A44'],
      'fill-extrusion-height': houseHeight('top') as never,
      'fill-extrusion-base': houseHeight('base') as never,
    },
  })
  m.addSource('trees', { type: 'geojson', data: trees as never })
  const layout = (scale: number) =>
    ({
      'icon-image': ['concat', 'tree-', ['to-string', ['get', 'v']]],
      'icon-size': [
        'interpolate', ['linear'], ['zoom'],
        12.5, ['*', 0.14 * scale, ['get', 's']],
        14, ['*', 0.26 * scale, ['get', 's']],
        16.5, ['*', 0.7 * scale, ['get', 's']],
      ],
      'icon-anchor': 'bottom',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-pitch-alignment': 'viewport',
      'icon-rotation-alignment': 'viewport',
      'symbol-z-order': 'viewport-y',
    }) as never
  // a quarter of the trees while zoomed out (the forest fill carries the rest), all when close
  m.addLayer({ id: 'trees-sparse', type: 'symbol', source: 'trees', minzoom: 12.5, maxzoom: 14.8, filter: ['==', ['get', 'd'], 0], layout: layout(1.15) })
  m.addLayer({ id: 'trees', type: 'symbol', source: 'trees', minzoom: 14.8, layout: layout(1) })
}

/** Houses and trees drawn in 3D (walls, roofs, their shadow, tree sprites). */
const HOUSES_3D = ['walls', 'roofs', 'house-shadow', 'trees', 'trees-sparse']

/**
 * 3D: the houses with walls, roofs and shadow, and the trees; 2D: only the house footprints,
 * so the plain map stays quiet when zoomed in. `houses` = the Houses switch.
 */
export function setHouseView(m: MlMap, view: MapViewMode, houses: boolean) {
  const show = (id: string, on: boolean) => m.getLayer(id) && m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none')
  for (const id of HOUSES_3D) show(id, view === '3d' && (houses || id.startsWith('trees')))
  show('footprints', view !== '3d' && houses)
}

// ---- names of hills and rivers ------------------------------------------------------------------

export interface LandLabel {
  name: string
  kind: 'hill' | 'river'
  point: [number, number]
}

/** Hills and rivers as quiet italic names (DOM markers: the basemap has no glyphs). */
export function addLandLabels(lib: Lib, m: MlMap, labels: LandLabel[]) {
  for (const l of labels) {
    const el = document.createElement('span')
    el.className = `land-label is-${l.kind}`
    el.setAttribute('aria-hidden', 'true')
    el.textContent = l.kind === 'river' ? l.name.split('').join('\u2009') : l.name
    new lib.Marker({ element: el, anchor: 'center' }).setLngLat(l.point).addTo(m)
  }
}

/**
 * Zoom classes on the map box: names and markers that would crowd each other when zoomed out
 * are hidden or shrunk by CSS (`.map.is-far`, `.map.is-mid`).
 */
export function trackZoomClasses(m: MlMap) {
  const box = m.getContainer()
  const set = () => {
    const z = m.getZoom()
    box.classList.toggle('is-far', z < 12.2)
    box.classList.toggle('is-mid', z >= 12.2 && z < 13.4)
  }
  m.on('zoom', set)
  set()
}

// ---- view ---------------------------------------------------------------------------------------

/**
 * 3D: terrain and an oblique camera; flat: no terrain, seen from above. `terrain` replaces the
 * illustrated relief (Real 3D: LGL DGM1 at exaggeration 1, lgl3d.ts).
 */
/** The drawn map's elevation layers: tint, hill shading and contour lines (3D only). */
const RELIEF_LAYERS = ['relief-tint', 'hillshade', 'contour', 'contour-index']
/** The city's land cover fills (style.ts `land('base')`). */
const LAND_LAYERS = ['farmland', 'meadow', 'orchard', 'park', 'residential', 'forest']

export function applyView(m: MlMap, view: MapViewMode, animate: boolean, terrain?: TerrainSpecification) {
  if (!m.getSource('dem')) return // a custom BASEMAP_STYLE without relief stays flat
  // 2D is the plain map: no elevation drawn into it (Rico, 9 Dec 2026: "ohne Krickeleien")
  for (const id of RELIEF_LAYERS) {
    if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', view === '3d' ? 'visible' : 'none')
  }
  // the watercolour textures of the land fade when zoomed in on the flat map
  const fade = view === '3d' ? 1 : ['interpolate', ['linear'], ['zoom'], 14, 1, 17, 0.4]
  for (const id of LAND_LAYERS) if (m.getLayer(id)) m.setPaintProperty(id, 'fill-opacity', fade as never)
  if (m.getLayer('paper')) m.setPaintProperty('paper', 'background-opacity', fade as never)
  m.setTerrain(view === '3d' ? (terrain ?? { source: 'dem', exaggeration: TERRAIN_EXAGGERATION }) : null)
  // tilting shows more of the land in the distance, so come closer when tilting, back when flat
  const flatNow = m.getPitch() < 5
  const shift = view === '3d' && flatNow ? MAP_3D_ZOOM_IN : view === 'flat' && !flatNow ? -MAP_3D_ZOOM_IN : 0
  const camera = {
    ...(view === '3d' ? { pitch: MAP_3D_PITCH, bearing: MAP_3D_BEARING } : { pitch: 0, bearing: 0 }),
    zoom: m.getZoom() + shift,
  }
  if (animate) m.easeTo({ ...camera, duration: 900 })
  else m.jumpTo(camera)
}

/** Weak devices and reduced motion start flat (the toggle still offers 3D). */
export function defaultView(): MapViewMode {
  const nav = navigator as Navigator & { deviceMemory?: number }
  const weak = (nav.deviceMemory ?? 8) < 4 || (navigator.hardwareConcurrency ?? 8) < 4
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return weak || still ? 'flat' : '3d'
}
