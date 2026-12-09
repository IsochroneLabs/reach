import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resample, summarize } from './profile.ts'

test('resample: a point every 10 m and the end', () => {
  // ≈ 111 m north
  const { d, pts } = resample([
    [9, 48.5],
    [9, 48.501],
  ])
  assert.equal(pts.length, 13)
  assert.equal(d[1], 10)
  assert.ok(Math.abs(d[d.length - 1] - 111.3) < 0.5)
})

test('a steady 5 % climb: 10 m up over 200 m, no descent', () => {
  const d = Array.from({ length: 21 }, (_, i) => i * 10)
  const p = summarize(d, d.map((x) => 300 + x * 0.05))
  assert.ok(Math.abs(p.up - 10) < 0.6, `up ${p.up}`)
  assert.ok(p.down < 0.01)
  assert.ok(Math.abs(p.maxGrade - 5) < 0.3, `grade ${p.maxGrade}`)
})

test('a bridge (a deep, short dip in the bare-ground model) is bridged, not climbed', () => {
  const d = Array.from({ length: 21 }, (_, i) => i * 10)
  const h = d.map((x) => (x >= 80 && x <= 120 ? 312 : 320))
  const p = summarize(d, h)
  assert.ok(p.up < 0.5 && p.down < 0.5, `up ${p.up} down ${p.down}`)
})

test('a long valley stays a valley', () => {
  const d = Array.from({ length: 41 }, (_, i) => i * 10)
  const h = d.map((x) => 320 - 10 * Math.sin((Math.PI * x) / 400))
  const p = summarize(d, h)
  assert.ok(p.down > 9 && p.up > 9, `up ${p.up} down ${p.down}`)
})
