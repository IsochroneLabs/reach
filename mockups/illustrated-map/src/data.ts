/** Loads the files of scripts/make_data.py and expands the compact ones into GeoJSON. */
import type { LonLat } from '../../../web/src/geo/laea.ts'
import type { ElevationGrid } from './mock.ts'

type FC = GeoJSON.FeatureCollection

export interface Data {
  base: FC
  buildings: FC
  trees: FC
  bus: FC
  places: {
    campus: { id: string; name: string; point: LonLat }[]
    mensa: { id: string; name: string; point: LonLat }[]
    station: { name: string; point: LonLat | null }
  }
  /** [cell id, lon, lat, elevation m] of cells with buildings */
  cells: [string, number, number, number][]
  elevation: ElevationGrid
  demAttribution: { source: string; name: string; producer: string; license: string }[]
}

const BASE = `${import.meta.env.BASE_URL}data/`

async function get<T>(name: string): Promise<T> {
  const r = await fetch(BASE + name)
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}. Run scripts/make_data.py first (README.md).`)
  return r.json() as Promise<T>
}

function buildings(raw: { roofs: string[]; records: [number, number, number, number, number, number[]][] }): FC {
  const features: GeoJSON.Feature[] = raw.records.map(([part, base, top, roof, landmark, d]) => {
    const ring: LonLat[] = []
    let x = 0
    let y = 0
    for (let i = 0; i < d.length; i += 2) {
      x += d[i]
      y += d[i + 1]
      ring.push([x / 1e5, y / 1e5])
    }
    ring.push(ring[0])
    return {
      type: 'Feature',
      properties: { part: part ? 'roof' : 'wall', base: base / 10, top: top / 10, roof: roof >= 0 ? raw.roofs[roof] : null, landmark },
      geometry: { type: 'Polygon', coordinates: [ring] },
    }
  })
  return { type: 'FeatureCollection', features }
}

function trees(raw: { scale: number; pts: number[] }): FC {
  const features: GeoJSON.Feature[] = []
  for (let i = 0; i < raw.pts.length; i += 2) {
    const lon = raw.pts[i] / raw.scale
    const lat = raw.pts[i + 1] / raw.scale
    const k = (raw.pts[i] * 31 + raw.pts[i + 1]) >>> 0
    features.push({
      type: 'Feature',
      properties: { v: k % 3, s: 0.8 + (k % 40) / 100, d: (k >>> 3) % 4 },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    })
  }
  return { type: 'FeatureCollection', features }
}

export async function loadData(): Promise<Data> {
  const [base, b, t, bus, places, cells, elevation, demAttribution] = await Promise.all([
    get<FC>('base.geojson'),
    get<Parameters<typeof buildings>[0]>('buildings.json'),
    get<Parameters<typeof trees>[0]>('trees.json'),
    get<FC>('bus.geojson'),
    get<Data['places']>('places.json'),
    get<Data['cells']>('cells.json'),
    get<ElevationGrid>('elevation.json'),
    get<Data['demAttribution']>('dem/attribution.json'),
  ])
  return { base, buildings: buildings(b), trees: trees(t), bus, places, cells, elevation, demAttribution }
}
