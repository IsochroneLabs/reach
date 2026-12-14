/**
 * Position of the sun for the sun-and-shadow view of the LGL map (notes N47): azimuth and
 * altitude for a place and time, after the low-precision formulas of the Astronomical Almanac
 * (as SunCalc uses them; about 0.01° for these years, far below what a shadow on the map shows).
 */

const RAD = Math.PI / 180
const J2000 = 2451545
const DAY_MS = 86_400_000

export interface SunPosition {
  /** degrees clockwise from north (90 = east, 180 = south) */
  azimuth: number
  /** degrees above the horizon (negative = below) */
  altitude: number
}

export function sunPosition(date: Date, lat: number, lon: number): SunPosition {
  const d = date.valueOf() / DAY_MS + 2440587.5 - J2000
  const m = RAD * (357.5291 + 0.98560028 * d)
  const c = RAD * (1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m))
  const l = m + c + RAD * 102.9372 + Math.PI
  const e = RAD * 23.4397
  const dec = Math.asin(Math.sin(e) * Math.sin(l))
  const ra = Math.atan2(Math.sin(l) * Math.cos(e), Math.cos(l))
  const phi = RAD * lat
  const h = RAD * (280.16 + 360.9856235 * d) + RAD * lon - ra
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h))
  const fromSouth = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi))
  return { azimuth: (fromSouth / RAD + 180 + 360) % 360, altitude: altitude / RAD }
}

/** Last Sunday of a month (UTC date), for the EU summer-time rule. */
function lastSunday(year: number, month: number): number {
  const last = new Date(Date.UTC(year, month + 1, 0))
  return last.getUTCDate() - last.getUTCDay()
}

/** Hours Tübingen is ahead of UTC on that day: 2 in summer time (last Sunday of March to last
 * Sunday of October), else 1. The switch at 01:00 UTC is ignored (one hour twice a year). */
export function berlinOffset(year: number, month: number, day: number): number {
  const start = Date.UTC(year, 2, lastSunday(year, 2))
  const end = Date.UTC(year, 9, lastSunday(year, 9))
  const t = Date.UTC(year, month, day)
  return t >= start && t < end ? 2 : 1
}

/** The moment of a local Tübingen clock time (hours, e.g. 14.5 = 14:30) on a date. */
export function berlinTime(year: number, month: number, day: number, hours: number): Date {
  return new Date(Date.UTC(year, month, day) + (hours - berlinOffset(year, month, day)) * 3_600_000)
}

/** Unit vector towards the sun in the frame of the LGL layer (x east, y south, z up). */
export function sunVector({ azimuth, altitude }: SunPosition): [number, number, number] {
  const az = azimuth * RAD
  const el = altitude * RAD
  return [Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)]
}

/** Compass word key for an azimuth: n, ne, e, se, s, sw, w, nw. */
export function compass(azimuth: number): 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw' {
  return (['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const)[Math.round(azimuth / 45) % 8]
}
