import assert from 'node:assert/strict'
import { test } from 'node:test'

import { berlinOffset, berlinTime, compass, sunPosition, sunVector } from './sun.ts'

const TUE = { lat: 48.519, lon: 9.057 }

test('summer solstice noon in Tübingen: the sun stands south, ≈ 65° high', () => {
  // local solar noon ≈ 13:24 CEST (9.06° E, equation of time −2 min)
  const p = sunPosition(berlinTime(2026, 5, 21, 13.4), TUE.lat, TUE.lon)
  assert.ok(Math.abs(p.altitude - (90 - 48.519 + 23.44)) < 0.6, `altitude ${p.altitude}`)
  assert.ok(Math.abs(p.azimuth - 180) < 3, `azimuth ${p.azimuth}`)
})

test('winter solstice noon: ≈ 18° high; at 7:00 the sun is below the horizon', () => {
  const noon = sunPosition(berlinTime(2026, 11, 21, 12.4), TUE.lat, TUE.lon)
  assert.ok(Math.abs(noon.altitude - (90 - 48.519 - 23.44)) < 0.6, `altitude ${noon.altitude}`)
  assert.ok(sunPosition(berlinTime(2026, 11, 21, 7), TUE.lat, TUE.lon).altitude < 0)
})

test('equinox morning: the sun rises in the east', () => {
  const p = sunPosition(berlinTime(2026, 2, 20, 7.5), TUE.lat, TUE.lon)
  assert.ok(p.azimuth > 80 && p.azimuth < 110, `azimuth ${p.azimuth}`)
  assert.equal(compass(p.azimuth), 'e')
})

test('summer time from the last Sunday of March to the last Sunday of October', () => {
  assert.equal(berlinOffset(2026, 2, 28), 1)
  assert.equal(berlinOffset(2026, 2, 29), 2)
  assert.equal(berlinOffset(2026, 9, 24), 2)
  assert.equal(berlinOffset(2026, 9, 25), 1)
})

test('sun vector in the layer frame: south sun points to +y (y runs south)', () => {
  const [x, y, z] = sunVector({ azimuth: 180, altitude: 45 })
  assert.ok(Math.abs(x) < 1e-9 && y > 0.7 && z > 0.7)
})
