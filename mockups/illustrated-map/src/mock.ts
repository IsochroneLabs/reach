/**
 * ============================================================================================
 *  MOCK DATA — NOT reach's method. Nothing here comes from routing or from docs/methodology.md.
 * ============================================================================================
 * Fake travel times and a fake fit, only so the mockup has something plausible to draw while the
 * fit API (S1.10) is not served. Travel times are straight-line distance × detour factor ÷ a
 * speed; the bike climb is the elevation difference from the cached DEM plus a made-up allowance
 * for hills on the way; the fit mixes those with deterministic noise. Pure functions, no DOM
 * (node --test runs mock.test.ts).
 */
import { cellIdAt, toLaea, type LonLat } from '../../../web/src/geo/laea.ts'

export type MockMode = 'walk' | 'bike' | 'bus'

export interface Place {
  id: string
  name: string
  short: string
  point: LonLat
  /** share of the fake student's trips (weights of the mock fit) */
  weight: number
}

export interface Trip {
  place: Place
  mode: MockMode
  minutes: number
  /** metres uphill by bike (bike trips only; mock) */
  climbM: number
}

export interface ElevationGrid {
  west: number
  south: number
  dlon: number
  dlat: number
  nx: number
  ny: number
  values: number[]
}

/** Made-up constants of the mock model (not config/config.yaml values). */
export const MOCK = {
  detour: 1.3,
  walkMPerMin: 80,
  bikeMPerMin: 250,
  bikeMinPerClimbM: 1 / 8,
  busMPerMin: 330,
  busWaitMin: 6,
  fineMin: 10,
  decayMin: 16,
  noise: 4,
} as const

/** Metric distance via the EPSG:3035 projection of laea.ts (never in degrees). */
export function distanceM(a: LonLat, b: LonLat): number {
  const [ea, na] = toLaea(a)
  const [eb, nb] = toLaea(b)
  return Math.hypot(ea - eb, na - nb)
}

export function elevationAt(g: ElevationGrid, [lon, lat]: LonLat): number {
  const i = Math.min(g.nx - 1, Math.max(0, Math.round((lon - g.west) / g.dlon)))
  const j = Math.min(g.ny - 1, Math.max(0, Math.round((lat - g.south) / g.dlat)))
  return g.values[j * g.nx + i]
}

/** Elevation profile along a line, `n` samples. */
export function profile(g: ElevationGrid, line: LonLat[], n = 48): number[] {
  const out: number[] = []
  for (let k = 0; k < n; k++) {
    const t = (k / (n - 1)) * (line.length - 1)
    const i = Math.min(line.length - 2, Math.floor(t))
    const f = t - i
    const p: LonLat = [line[i][0] + (line[i + 1][0] - line[i][0]) * f, line[i][1] + (line[i + 1][1] - line[i][1]) * f]
    out.push(elevationAt(g, p))
  }
  return out
}

/** Metres uphill along a profile (ignores wiggles under 1 m). */
export function climb(prof: number[]): number {
  let up = 0
  for (let i = 1; i < prof.length; i++) {
    const d = prof[i] - prof[i - 1]
    if (d > 1) up += d
  }
  return Math.round(up)
}

/**
 * An illustrative path, not a routed one: a gentle curve from `a` to `b` (offset by a fixed
 * share of the distance, side chosen from the cell id) so the dashed line reads as a route.
 */
export function fakeRoute(a: LonLat, b: LonLat, n = 40): LonLat[] {
  const side = hash(`${a[0].toFixed(4)}${b[1].toFixed(4)}`) % 2 ? 1 : -1
  const mx = (a[0] + b[0]) / 2
  const my = (a[1] + b[1]) / 2
  const dx = b[0] - a[0]
  const dy = (b[1] - a[1]) * 1.5 // lat degrees are longer than lon degrees at 48.5° N
  const c: LonLat = [mx - dy * 0.18 * side, my + (dx * 0.18 * side) / 1.5]
  const out: LonLat[] = []
  for (let k = 0; k < n; k++) {
    const t = k / (n - 1)
    const u = 1 - t
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]])
  }
  return out
}

export function trips(origin: LonLat, places: Place[], g: ElevationGrid): Trip[] {
  return places.map((place) => {
    const d = distanceM(origin, place.point) * MOCK.detour
    const up = climb(profile(g, fakeRoute(origin, place.point), 24))
    const walk = d / MOCK.walkMPerMin
    const bike = 2 + d / MOCK.bikeMPerMin + up * MOCK.bikeMinPerClimbM
    const bus = MOCK.busWaitMin + d / MOCK.busMPerMin
    const [mode, minutes] = (
      [
        ['walk', walk],
        ['bike', bike],
        ['bus', bus],
      ] as [MockMode, number][]
    ).reduce((best, x) => (x[1] < best[1] ? x : best))
    return { place, mode, minutes: Math.max(1, Math.round(minutes)), climbM: up }
  })
}

/** Fake fit 0–100 from the trips (exponential decay after a fine time) plus fixed noise. */
export function mockFit(ts: Trip[], key: string): number {
  const total = ts.reduce((s, t) => s + t.place.weight, 0) || 1
  const score = ts.reduce((s, t) => {
    const over = Math.max(0, t.minutes - MOCK.fineMin)
    return s + t.place.weight * 100 * Math.exp(-over / MOCK.decayMin)
  }, 0)
  const noise = ((hash(key) % 1000) / 1000 - 0.5) * 2 * MOCK.noise
  return Math.max(0, Math.min(100, Math.round(score / total + noise)))
}

/** Share of places with a lower fit, 0–100 ("better than x % of places"). */
export function betterThan(fit: number, all: number[]): number {
  if (!all.length) return 0
  return Math.round((all.filter((f) => f < fit).length / all.length) * 100)
}

export function cellAt(point: LonLat): string {
  return cellIdAt(point)
}

/** FNV-1a, stable across runs. */
export function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Candidate areas for "Top areas" (hand-placed centres; mock). */
export const MOCK_AREAS: { name: string; centre: LonLat }[] = [
  { name: 'Südstadt', centre: [9.0605, 48.5112] },
  { name: 'Wanne', centre: [9.0668, 48.5327] },
  { name: 'Altstadt', centre: [9.0548, 48.5205] },
  { name: 'Weststadt', centre: [9.0405, 48.5163] },
  { name: 'Lustnau', centre: [9.0815, 48.5262] },
  { name: 'Derendingen', centre: [9.0545, 48.5025] },
  { name: 'Österberg', centre: [9.0655, 48.5205] },
  { name: 'Waldhäuser-Ost', centre: [9.0505, 48.5395] },
  { name: 'Schönblick', centre: [9.0325, 48.5265] },
]

/** Convex hull (monotone chain) of lon/lat points. */
export function hull(pts: LonLat[]): LonLat[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (p.length < 3) return p
  const cross = (o: LonLat, a: LonLat, b: LonLat) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: LonLat[] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: LonLat[] = []
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

/** Chaikin corner cutting on a closed ring: hand-drawn-looking soft outline. */
export function smooth(ring: LonLat[], rounds = 3): LonLat[] {
  let r = ring
  for (let k = 0; k < rounds; k++) {
    const out: LonLat[] = []
    for (let i = 0; i < r.length; i++) {
      const a = r[i]
      const b = r[(i + 1) % r.length]
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75])
    }
    r = out
  }
  return r
}

/** Push a ring outwards from its centroid by `m` metres (approximate, small areas). */
export function grow(ring: LonLat[], m: number): LonLat[] {
  const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length
  const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length
  return ring.map(([x, y]) => {
    const d = distanceM([cx, cy], [x, y]) || 1
    const f = (d + m) / d
    return [cx + (x - cx) * f, cy + (y - cy) * f]
  })
}
