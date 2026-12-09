/**
 * Elevation profile of a live walk or bike route (notes N47): heights from our own Terrarium
 * tiles, never from a service. With LGL data (local only) the DGM1 tiles at z15 (1.6 m per
 * pixel), else the illustrated map's Mapterhorn tiles at z12 (≈ 20 m per pixel, around
 * Tübingen also from the LGL DGM1).
 */
import type { LonLat } from '../api/types'
import { LGL3D, LGL3D_BASE } from '../config'
import { resample, summarize, type Profile } from '../logic/profile'
import { ILLUSTRATED } from './style'

export type { Profile }

/** Decode one Terrarium tile (WebP/PNG) into heights in metres. */
export async function decodeTerrarium(buf: ArrayBuffer): Promise<Float32Array> {
  const bmp = await createImageBitmap(new Blob([buf]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(bmp, 0, 0)
  const px = g.getImageData(0, 0, bmp.width, bmp.height).data
  const h = new Float32Array(bmp.width * bmp.height)
  for (let i = 0; i < h.length; i++) h[i] = px[4 * i] * 256 + px[4 * i + 1] + px[4 * i + 2] / 256 - 32768
  return h
}

interface Grid {
  n: number
  h: Float32Array
}
const tiles = new Map<string, Promise<Grid | null>>()

function tile(url: string): Promise<Grid | null> {
  let p = tiles.get(url)
  if (!p) {
    p = fetch(url)
      .then(async (r) => {
        // the dev server answers a missing file with the app page: only an image counts
        if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image')) return null
        const h = await decodeTerrarium(await r.arrayBuffer())
        return { n: Math.round(Math.sqrt(h.length)), h }
      })
      .catch(() => null)
    tiles.set(url, p)
  }
  return p
}

const SOURCES: { base: string; z: number }[] = [
  ...(LGL3D ? [{ base: `${LGL3D_BASE}dem/`, z: 15 }] : []),
  { base: `${ILLUSTRATED}dem/`, z: 12 },
]

/** Height at a point: bilinear between pixel centres, as MapLibre samples the terrain. */
async function heightAt([lon, lat]: LonLat): Promise<number | null> {
  for (const { base, z } of SOURCES) {
    const k = 2 ** z
    const fx = ((lon + 180) / 360) * k
    const fy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * k
    const x = Math.floor(fx)
    const y = Math.floor(fy)
    const g = await tile(`${base}${z}/${x}/${y}.webp`)
    if (!g) continue
    const gx = Math.min(Math.max((fx - x) * g.n - 0.5, 0), g.n - 1.001)
    const gy = Math.min(Math.max((fy - y) * g.n - 0.5, 0), g.n - 1.001)
    const i = Math.floor(gx)
    const j = Math.floor(gy)
    const tx = gx - i
    const ty = gy - j
    const a = g.h[j * g.n + i] * (1 - tx) + g.h[j * g.n + i + 1] * tx
    const b = g.h[(j + 1) * g.n + i] * (1 - tx) + g.h[(j + 1) * g.n + i + 1] * tx
    return a * (1 - ty) + b * ty
  }
  return null
}

const profiles = new Map<string, Promise<Profile | null>>()

/** Profile of a route line, cached by its key. */
export function routeProfile(key: string, coords: LonLat[]): Promise<Profile | null> {
  let p = profiles.get(key)
  if (!p) {
    p = (async () => {
      const { d, pts } = resample(coords)
      if (pts.length < 2) return null
      const h = await Promise.all(pts.map(heightAt))
      if (h.some((v) => v == null)) return null
      return summarize(d, h as number[])
    })()
    profiles.set(key, p)
  }
  return p
}
