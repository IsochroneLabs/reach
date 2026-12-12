/**
 * Elevation profile of a route (notes N47), pure: points every 10 m along the line, then the
 * climb, descent and steepest stretch of their heights. The heights come from map/elevation.ts.
 */
import type { LonLat } from '../api/types'

/** Metres between two points (equirectangular: exact enough over a few metres). */
function metres(a: LonLat, b: LonLat): number {
  const k = Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180))
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * 111_320
}

/** Points every `step` metres along the line (and its end), with their distance from the start. */
export function resample(coords: LonLat[], step = 10): { d: number[]; pts: LonLat[] } {
  const d: number[] = [0]
  const pts: LonLat[] = coords.length ? [coords[0]] : []
  let along = 0
  let next = step
  for (let i = 1; i < coords.length; i++) {
    const seg = metres(coords[i - 1], coords[i])
    while (seg > 0 && next <= along + seg) {
      const t = (next - along) / seg
      pts.push([
        coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t,
        coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t,
      ])
      d.push(next)
      next += step
    }
    along += seg
  }
  if (coords.length > 1 && along - d[d.length - 1] > 0.5) {
    pts.push(coords[coords.length - 1])
    d.push(along)
  }
  return { d, pts }
}

export interface Profile {
  /** metres from the start, and the height there (m above sea level, DHHN2016) */
  d: number[]
  h: number[]
  /** total climb and descent in metres */
  up: number
  down: number
  /** steepest stretch over 50 m, percent (uphill or downhill) */
  maxGrade: number
  length: number
}

/** Longest dip (in metres) that is taken for a bridge: the terrain model is the bare ground. */
const BRIDGE_M = 80
/** Dip depth below both ends that marks a bridge, metres. */
const BRIDGE_DIP = 2

/**
 * Totals of a sampled profile. A short, deep dip between two higher points is a bridge (the
 * DGM1 has the river below it, not the deck) and is bridged by a straight line; the heights
 * are then averaged over 30 m so the 1 m noise of the model does not add up as climbing.
 */
export function summarize(d: number[], raw: number[]): Profile {
  const h = raw.slice()
  for (let i = 0; i < h.length; i++) {
    let best = -1
    for (let j = i + 2; j < h.length && d[j] - d[i] <= BRIDGE_M; j++) if (h[j] >= h[i] - 1) best = j
    if (best < 0) continue
    let low = Infinity
    for (let k = i + 1; k < best; k++) low = Math.min(low, h[k])
    if (low < Math.min(h[i], h[best]) - BRIDGE_DIP) {
      for (let k = i + 1; k < best; k++) h[k] = h[i] + ((h[best] - h[i]) * (d[k] - d[i])) / (d[best] - d[i])
    }
  }
  const s = h.map((_, i) => {
    let sum = 0
    let n = 0
    for (let k = i - 1; k <= i + 1; k++) {
      if (k >= 0 && k < h.length) {
        sum += h[k]
        n++
      }
    }
    return sum / n
  })
  let up = 0
  let down = 0
  for (let i = 1; i < s.length; i++) {
    const dh = s[i] - s[i - 1]
    if (dh > 0) up += dh
    else down -= dh
  }
  let maxGrade = 0
  for (let i = 0, j = 0; i < s.length; i++) {
    while (j < s.length - 1 && d[j] - d[i] < 50) j++
    if (d[j] - d[i] >= 40) maxGrade = Math.max(maxGrade, (Math.abs(s[j] - s[i]) / (d[j] - d[i])) * 100)
  }
  return { d, h: s, up, down, maxGrade, length: d[d.length - 1] ?? 0 }
}

