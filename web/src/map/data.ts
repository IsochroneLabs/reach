/** Houses and trees of the illustrated basemap: compact files expanded into GeoJSON here. */
import { ILLUSTRATED, type IllustratedMeta } from './style'

/** The two GeoJSON shapes used here (the app has no GeoJSON type package). */
export interface Feature {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry: { type: 'Polygon'; coordinates: [number, number][][] } | { type: 'Point'; coordinates: [number, number] }
}
export interface FC {
  type: 'FeatureCollection'
  features: Feature[]
}
type BuildingRecord = [part: number, baseDm: number, topDm: number, roof: number, landmark: number, ring: number[]]

async function get<T>(name: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${ILLUSTRATED}${name}`, { signal })
  if (!r.ok) throw new Error(`${ILLUSTRATED}${name}: HTTP ${r.status}`)
  return r.json() as Promise<T>
}

export function loadMeta(signal?: AbortSignal): Promise<IllustratedMeta> {
  return get<IllustratedMeta>('meta.json', signal)
}

/** Names of hills and rivers (labels.json). */
export function loadLabels(signal?: AbortSignal): Promise<{ name: string; kind: 'hill' | 'river'; point: [number, number] }[]> {
  return get('labels.json', signal)
}

/** Walls and roof slabs; rings are 1e-5° integers, first point absolute, then deltas. */
export async function loadBuildings(signal?: AbortSignal): Promise<FC> {
  const raw = await get<{ roofs: string[]; records: BuildingRecord[] }>('buildings.json', signal)
  const features: Feature[] = raw.records.map(([part, base, top, roof, landmark, d]) => {
    const ring: [number, number][] = []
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

/** Tree points with a sprite variant `v`, a size factor `s` and a density class `d` (0–3). */
export async function loadTrees(signal?: AbortSignal): Promise<FC> {
  const raw = await get<{ scale: number; pts: number[] }>('trees.json', signal)
  const features: Feature[] = []
  for (let i = 0; i < raw.pts.length; i += 2) {
    const k = (raw.pts[i] * 31 + raw.pts[i + 1]) >>> 0
    features.push({
      type: 'Feature',
      properties: { v: k % 3, s: 0.8 + (k % 40) / 100, d: (k >>> 3) % 4 },
      geometry: { type: 'Point', coordinates: [raw.pts[i] / raw.scale, raw.pts[i + 1] / raw.scale] },
    })
  }
  return { type: 'FeatureCollection', features }
}
