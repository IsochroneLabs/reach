import assert from 'node:assert/strict'
import { test } from 'node:test'

import { betterThan, climb, distanceM, fakeRoute, grow, hull, mockFit, smooth, trips, type ElevationGrid, type Place } from './mock.ts'

const flat: ElevationGrid = { west: 9, south: 48.5, dlon: 0.01, dlat: 0.01, nx: 20, ny: 10, values: Array(200).fill(320) }
const hill: ElevationGrid = { ...flat, values: flat.values.map((_, k) => 320 + (k % 20) * 10) } // rises eastwards
const campus: Place = { id: 'c', name: 'Campus', short: 'Campus', point: [9.1, 48.52], weight: 1 }

test('distance is metric: 0.01° of latitude is about 1.1 km', () => {
  const d = distanceM([9.05, 48.5], [9.05, 48.51])
  assert.ok(d > 1100 && d < 1125, String(d))
})

test('climb counts only uphill metres', () => {
  assert.equal(climb([300, 310, 305, 330]), 35)
  assert.equal(climb([330, 320, 300]), 0)
})

test('closer places get a higher fit; fit stays in 0–100', () => {
  const near = mockFit(trips([9.095, 48.52], [campus], flat), 'k')
  const far = mockFit(trips([9.0, 48.5], [campus], flat), 'k')
  assert.ok(near > far, `${near} > ${far}`)
  for (const f of [near, far]) assert.ok(f >= 0 && f <= 100)
})

test('an uphill ride takes longer by bike than the same ride on the flat', () => {
  const origin: [number, number] = [9.05, 48.52]
  const onFlat = trips(origin, [campus], flat)[0]
  const uphill = trips(origin, [campus], hill)[0]
  assert.ok(uphill.climbM > 0)
  assert.ok(uphill.minutes >= onFlat.minutes)
})

test('route starts and ends at its points', () => {
  const r = fakeRoute([9.0, 48.5], [9.1, 48.55])
  assert.deepEqual(r[0], [9.0, 48.5])
  assert.ok(Math.abs(r[r.length - 1][0] - 9.1) < 1e-12 && Math.abs(r[r.length - 1][1] - 48.55) < 1e-12)
})

test('betterThan is a percentile', () => {
  assert.equal(betterThan(50, [10, 20, 60, 70]), 50)
  assert.equal(betterThan(5, []), 0)
})

test('hull, smooth and grow give a closed soft ring around the points', () => {
  const h = hull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]])
  assert.equal(h.length, 4)
  assert.equal(smooth(h, 2).length, 16)
  const g = grow(h.map(([x, y]) => [9 + x * 0.001, 48.5 + y * 0.001]), 20)
  assert.equal(g.length, 4)
})
